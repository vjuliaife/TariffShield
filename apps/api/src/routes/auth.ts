import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  pool,
  recordAuthenticationAttempt,
  getFailedAuthAttempts,
  recordSecurityIncident,
  createSession,
  getActiveSessionCount,
  revokeOldestSession,
  revokeSession,
  createRefreshToken,
  validateRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
} from '../db.js';
import {
  hashPassword,
  verifyPassword,
  signToken,
  authMiddleware,
  MAX_SESSIONS,
  type AuthedRequest,
} from '../auth.js';
import { env } from '../config/env.js';
import { enrollInOnboardingDrip } from '../services/onboarding-drip.js';
import { logger } from '../lib/logger.js';
import { createHash, createHmac, randomBytes } from 'crypto';

export const authRouter = Router();

// Looser than the signup/login limiter applied in index.ts: these routes
// require an already-valid session (authMiddleware), so they aren't
// credential-guessing targets the way signup/login are, but still
// shouldn't be uncapped.
const sessionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too many requests; try again shortly' },
});

const REFRESH_TOKEN_EXPIRY_DAYS = 30;

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function generateRefreshTokenPair(
  userId: string,
  req: { ip?: string; get?: (h: string) => string | undefined }
) {
  const rawToken = randomBytes(64).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
  const tokenPromise = createRefreshToken(
    userId,
    tokenHash,
    expiresAt,
    req.get?.('user-agent') ?? undefined,
    req.ip ?? undefined
  );
  return { rawToken, tokenPromise, expiresAt };
}

const SignupSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string().min(8),
  role: z.enum(['importer', 'surety_admin']).default('importer'),
  accept_tos: z.boolean().refine((val) => val === true, {
    message: 'Terms of Service must be accepted',
  }),
  // #322 — accept the current privacy policy version at signup
  privacyPolicyVersionId: z.string().optional(),
  referralCode: z
    .string()
    .trim()
    .regex(/^[A-Fa-f0-9]{12}$/)
    .optional(),
});

authRouter.post('/signup', async (req: Request, res: Response) => {
  const parse = SignupSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: 'invalid input', target: 'body', details: parse.error.issues });
    return;
  }
  const { email, password, role, privacyPolicyVersionId, referralCode } = parse.data;
  let referrerId: string | null = null;
  if (referralCode) {
    const referrer = await pool.query<{ id: string; email: string }>(
      `SELECT id, email FROM users
       WHERE role = 'importer' AND referral_code = upper($1)
       LIMIT 1`,
      [referralCode]
    );
    if (!referrer.rowCount || role !== 'importer') {
      res.status(400).json({ error: 'invalid referral code' });
      return;
    }
    if (referrer.rows[0]!.email === email) {
      res.status(400).json({ error: 'self-referrals are not allowed' });
      return;
    }
    referrerId = referrer.rows[0]!.id;
  }
  const hash = await hashPassword(password);
  try {
    // Resolve the current policy version to record at signup (#322)
    let policyVersionId = privacyPolicyVersionId;
    if (!policyVersionId) {
      const latestPolicy = await pool.query(
        'SELECT version_id FROM privacy_policy_versions ORDER BY effective_date DESC LIMIT 1'
      );
      policyVersionId = latestPolicy.rows[0]?.version_id;
    }

    const result = await pool.query(
      'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role',
      [email, hash, role]
    );
    const u = result.rows[0]!;

    if (referrerId) {
      await pool.query(
        `INSERT INTO importer_referrals (referrer_user_id, referred_user_id, referral_code)
         VALUES ($1, $2, upper($3))`,
        [referrerId, u.id, referralCode]
      );
    }

    // Record privacy policy acceptance transactionally with signup (#322)
    if (policyVersionId) {
      await pool.query(
        `INSERT INTO privacy_policy_acceptances
           (user_id, policy_version_id, ip_address, acceptance_channel)
         VALUES ($1, $2, $3, 'signup')
         ON CONFLICT (user_id, policy_version_id) DO NOTHING`,
        [u.id, policyVersionId, req.ip ?? null]
      );
    }

    // Record ToS acceptance at signup (#321)
    const latestTos = await pool.query(
      'SELECT version_id FROM tos_versions ORDER BY effective_date DESC LIMIT 1'
    );
    if (latestTos.rowCount) {
      await pool.query(
        `INSERT INTO tos_acceptances (user_id, tos_version, accepted_at, ip_address, user_agent, acceptance_method)
         VALUES ($1, $2, now(), $3, $4, 'signup')`,
        [u.id, latestTos.rows[0]?.version_id, req.ip ?? null, req.get('user-agent') ?? null]
      );
    }

    // #324 — surety_admin accounts start with a pending license verification record.
    // Operational routes (clawback, accrue-yield) are blocked until a platform admin
    // marks the record as 'verified' after checking NAIC / state DOI licensing data.
    if (role === 'surety_admin') {
      await pool.query(
        `INSERT INTO surety_license_verifications (user_id) VALUES ($1)
         ON CONFLICT (user_id) DO NOTHING`,
        [u.id]
      );
    }

    // #1044 — enrol importers into the onboarding drip sequence. Best-effort:
    // a failure here must not fail signup.
    if (role === 'importer') {
      await enrollInOnboardingDrip(u.id).catch((err) => {
        logger.error({ err, userId: u.id }, 'onboarding drip enrolment failed');
      });
    }

    const sessionId = await createSession(
      u.id,
      req.ip ?? undefined,
      req.get('user-agent') ?? undefined
    );
    const refreshToken = generateRefreshTokenPair(u.id, req);
    await refreshToken.tokenPromise;
    res.json({
      token: signToken({ id: u.id, email: u.email, role: u.role, sessionId }),
      refreshToken: refreshToken.rawToken,
      user: u,
    });
  } catch (err) {
    const e = err as { code?: string };
    if (e.code === '23505') {
      res.status(409).json({ error: 'email already registered' });
      return;
    }
    throw err;
  }
});

const LoginSchema = z.object({
  email: z.string().email().toLowerCase(),
  password: z.string(),
});

authRouter.post('/login', async (req: Request, res: Response) => {
  const parse = LoginSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: 'invalid input', target: 'body' });
    return;
  }

  const email = parse.data.email;
  const ipAddress = req.ip ?? 'unknown';
  const userAgent = req.get('user-agent') ?? 'unknown';

  const failedAttempts = await getFailedAuthAttempts(email, 30);
  if (failedAttempts >= 10) {
    await recordSecurityIncident('P1', `Brute-force attack detected on account ${email}`, email);
    res.status(429).json({ error: 'too many failed attempts, account locked for 30 minutes' });
    await recordAuthenticationAttempt(email, false, undefined, ipAddress, userAgent);
    return;
  }

  const r = await pool.query(
    'SELECT id, email, password_hash, role, locked_until, mfa_enabled, mfa_secret FROM users WHERE email = $1',
    [email]
  );
  if (r.rowCount === 0) {
    await recordAuthenticationAttempt(email, false, undefined, ipAddress, userAgent);
    res.status(401).json({ error: 'invalid credentials' });
    return;
  }

  const u = r.rows[0]!;
  if (u.locked_until && new Date(u.locked_until) > new Date()) {
    res.status(403).json({ error: 'account temporarily locked, try again later' });
    return;
  }

  if (!(await verifyPassword(parse.data.password, u.password_hash))) {
    await recordAuthenticationAttempt(email, false, u.id, ipAddress, userAgent);
    res.status(401).json({ error: 'invalid credentials' });
    return;
  }

  // #1014: MFA Challenge check if MFA is enabled on user account
  if (u.mfa_enabled) {
    const { mfaCode, recoveryCode } = req.body || {};
    if (!mfaCode && !recoveryCode) {
      res.status(200).json({ mfaRequired: true, message: 'MFA code or backup recovery code required' });
      return;
    }
    // Verify TOTP code or recovery code
    const isTotpValid = mfaCode && verifyTotpCode(u.mfa_secret, String(mfaCode));
    let isRecoveryValid = false;
    if (!isTotpValid && recoveryCode) {
      isRecoveryValid = await verifyAndConsumeRecoveryCode(u.id, String(recoveryCode));
    }
    if (!isTotpValid && !isRecoveryValid) {
      await recordAuthenticationAttempt(email, false, u.id, ipAddress, userAgent);
      res.status(401).json({ error: 'invalid MFA or recovery code' });
      return;
    }
  }

  await recordAuthenticationAttempt(email, true, u.id, ipAddress, userAgent);

  // SOC 2 CC6.1: enforce concurrent session limit before issuing a new session.
  const sessionLimit = MAX_SESSIONS[u.role as keyof typeof MAX_SESSIONS] ?? 5;
  const activeSessions = await getActiveSessionCount(u.id);
  if (activeSessions >= sessionLimit) {
    await revokeOldestSession(u.id);
  }

  const sessionId = await createSession(u.id, ipAddress, userAgent);
  const token = signToken({ id: u.id, email: u.email, role: u.role, sessionId });
  const refreshToken = generateRefreshTokenPair(u.id, req);
  await refreshToken.tokenPromise;

  res.json({
    token,
    refreshToken: refreshToken.rawToken,
    user: { id: u.id, email: u.email, role: u.role, mfaEnabled: Boolean(u.mfa_enabled) },
  });
});

authRouter.post('/logout', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const { sessionId } = (req as AuthedRequest).user;
  if (sessionId) {
    await revokeSession(sessionId);
  }
  const tokenHash = req.body?.refreshToken ? hashToken(req.body.refreshToken) : null;
  if (tokenHash) {
    await revokeRefreshToken(tokenHash);
  }
  res.json({ message: 'logged out' });
});

// ── #235: POST /auth/refresh — rotate refresh token and issue new access token ──

const RefreshSchema = z.object({
  refreshToken: z.string().min(1),
});

authRouter.post('/refresh', async (req: Request, res: Response) => {
  const parse = RefreshSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: 'invalid input', target: 'body' });
    return;
  }

  const tokenHash = hashToken(parse.data.refreshToken);
  const existing = await validateRefreshToken(tokenHash);
  if (!existing) {
    res.status(401).json({ error: 'invalid or expired refresh token' });
    return;
  }

  const newRefreshToken = randomBytes(64).toString('hex');
  const newRefreshHash = hashToken(newRefreshToken);
  const newExpiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000);

  await rotateRefreshToken(existing.id, newRefreshHash, newExpiresAt);

  const user = await pool.query<{ email: string; role: string }>(
    'SELECT email, role FROM users WHERE id = $1',
    [existing.userId]
  );
  if (!user.rowCount) {
    res.status(401).json({ error: 'user not found' });
    return;
  }

  const u = user.rows[0]!;
  const sessionId = await createSession(
    existing.userId,
    req.ip ?? undefined,
    req.get('user-agent') ?? undefined
  );
  const accessToken = signToken({
    id: existing.userId,
    email: u.email,
    role: u.role as 'importer' | 'surety_admin',
    sessionId,
  });

  res.json({ token: accessToken, refreshToken: newRefreshToken });
});

authRouter.get('/me', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const r = await pool.query('SELECT id, email, role FROM users WHERE id = $1', [user.id]);
  const row = r.rows[0];
  res.json({
    user: {
      id: user.id,
      email: row?.email ?? user.email,
      role: user.role,
    },
  });
});

const UpdateProfileSchema = z.object({
  fullName: z.string().trim().max(200).optional(),
  companyName: z.string().trim().max(200).optional(),
  email: z.string().email().toLowerCase().optional(),
});

authRouter.patch('/profile', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const parse = UpdateProfileSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: 'invalid input', details: parse.error.issues });
    return;
  }
  const { email } = parse.data;
  try {
    const r = await pool.query(
      `UPDATE users SET email = COALESCE($2, email) WHERE id = $1 RETURNING id, email, role`,
      [user.id, email ?? null]
    );
    const row = r.rows[0]!;
    res.json({
      user: { id: row.id, email: row.email, role: row.role },
      profile: { fullName: parse.data.fullName ?? '', companyName: parse.data.companyName ?? '' },
    });
  } catch (err) {
    const e = err as { code?: string };
    if (e.code === '23505') {
      res.status(409).json({ error: 'email already in use' });
      return;
    }
    throw err;
  }
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(12),
});

authRouter.post('/change-password', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const parse = ChangePasswordSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: 'invalid input', details: parse.error.issues });
    return;
  }
  const { currentPassword, newPassword } = parse.data;
  const strong = /[a-z]/.test(newPassword) && /[A-Z]/.test(newPassword) && /\d/.test(newPassword) && /[^A-Za-z0-9]/.test(newPassword);
  if (!strong) {
    res.status(400).json({ error: 'new password does not meet strength requirements' });
    return;
  }
  const r = await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  if (!r.rowCount) {
    res.status(404).json({ error: 'user not found' });
    return;
  }
  const ok = await verifyPassword(currentPassword, r.rows[0]!.password_hash);
  if (!ok) {
    res.status(401).json({ error: 'current password is incorrect' });
    return;
  }
  const hash = await hashPassword(newPassword);
  await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, user.id]);
  if (user.sessionId) {
    await revokeSession(user.sessionId);
  }
  res.json({ success: true });
});

// ── #308 — SAML 2.0 SSO for surety_admin accounts ────────────────────────────
//
// Two IdP configurations are supported: Okta and Azure AD.
// The SAML library (passport-saml) is optional at runtime; if SAML env vars
// are not configured the endpoints return 501 so the rest of the API is unaffected.
//
// SP-initiated flow:
//   GET  /auth/saml/:provider/login   → redirect to IdP AuthnRequest
//   POST /auth/saml/:provider/callback → receive SAMLResponse, issue JWT
//
// Metadata endpoint:
//   GET  /auth/saml/metadata          → SP metadata XML

const SAML_PROVIDERS = ['okta', 'azure'] as const;
type SamlProvider = (typeof SAML_PROVIDERS)[number];

function getSamlConfig(provider: SamlProvider): Record<string, string> | null {
  if (provider === 'okta') {
    if (!env.SAML_OKTA_ENTRY_POINT || !env.SAML_OKTA_CERT) return null;
    return { entryPoint: env.SAML_OKTA_ENTRY_POINT, cert: env.SAML_OKTA_CERT };
  }
  if (!env.SAML_AZURE_ENTRY_POINT || !env.SAML_AZURE_CERT) return null;
  return { entryPoint: env.SAML_AZURE_ENTRY_POINT, cert: env.SAML_AZURE_CERT };
}

// GET /auth/saml/metadata
authRouter.get('/saml/metadata', (_req: Request, res: Response) => {
  const entityId = env.SAML_SP_ENTITY_ID ?? 'https://tariffshield.io/saml/metadata';
  const acsUrl = env.SAML_SP_ACS_URL ?? 'https://tariffshield.io/auth/saml/okta/callback';
  const xml = `<?xml version="1.0"?>
<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">
  <SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="true"
    protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
      Location="${acsUrl}" index="1"/>
  </SPSSODescriptor>
</EntityDescriptor>`;
  res.set('Content-Type', 'application/xml').send(xml);
});

// GET /auth/saml/:provider/login — SP-initiated SSO; redirects to IdP
authRouter.get('/saml/:provider/login', (req: Request, res: Response) => {
  const provider = req.params.provider as SamlProvider;
  if (!SAML_PROVIDERS.includes(provider)) {
    res.status(404).json({ error: 'unknown SAML provider' });
    return;
  }
  const cfg = getSamlConfig(provider);
  if (!cfg) {
    res
      .status(501)
      .json({ error: `SAML SSO for '${provider}' is not configured on this instance` });
    return;
  }

  const entityId = env.SAML_SP_ENTITY_ID ?? 'https://tariffshield.io/saml/metadata';
  const acsUrl = env.SAML_SP_ACS_URL ?? `https://tariffshield.io/auth/saml/${provider}/callback`;
  const relayState = String(req.query.relay ?? '');

  // Build a minimal SP-initiated AuthnRequest redirect URL.
  // In production, use passport-saml or samlify for signed AuthnRequests.
  const requestId = `_${Date.now().toString(36)}`;
  const issueInstant = new Date().toISOString();
  const authnRequest =
    `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ` +
    `xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ` +
    `ID="${requestId}" Version="2.0" IssueInstant="${issueInstant}" ` +
    `AssertionConsumerServiceURL="${acsUrl}" ` +
    `ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST">` +
    `<saml:Issuer>${entityId}</saml:Issuer>` +
    `</samlp:AuthnRequest>`;

  const encoded = Buffer.from(authnRequest).toString('base64');
  const params = new URLSearchParams({ SAMLRequest: encoded });
  if (relayState) params.set('RelayState', relayState);

  res.redirect(`${cfg.entryPoint}?${params.toString()}`);
});

// POST /auth/saml/:provider/callback — receive and validate SAMLResponse, issue JWT
authRouter.post('/saml/:provider/callback', async (req: Request, res: Response) => {
  const provider = req.params.provider as SamlProvider;
  if (!SAML_PROVIDERS.includes(provider)) {
    res.status(404).json({ error: 'unknown SAML provider' });
    return;
  }
  const cfg = getSamlConfig(provider);
  if (!cfg) {
    res.status(501).json({ error: `SAML SSO for '${provider}' is not configured` });
    return;
  }

  const samlResponse = req.body?.SAMLResponse as string | undefined;
  if (!samlResponse) {
    res.status(400).json({ error: 'missing SAMLResponse' });
    return;
  }

  // Decode and do minimal XML attribute extraction.
  // Production: replace with passport-saml Strategy.verify() for full signature validation.
  let decoded: string;
  try {
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(samlResponse) || samlResponse.trim().length === 0) {
      throw new Error('invalid-base64');
    }
    decoded = Buffer.from(samlResponse, 'base64').toString('utf8');
  } catch {
    res.status(400).json({ error: 'malformed SAMLResponse' });
    return;
  }

  // Bound the input to the regexes below before they see it. A real SAML
  // assertion (including an embedded signing certificate) is a few KB;
  // 50 KB is generous headroom. Without a cap, an attacker can pick
  // decoded's length freely, and matching against unbounded attacker-
  // controlled input is itself the "uncontrolled data" half of a ReDoS —
  // no fixed regex rewrite closes that off on its own.
  const MAX_SAML_RESPONSE_LENGTH = 50_000;
  if (decoded.length > MAX_SAML_RESPONSE_LENGTH) {
    res.status(400).json({ error: 'SAMLResponse too large' });
    return;
  }

  // Extract NameID and email from assertion attributes
  const nameIdMatch = decoded.match(/<(?:saml:|)NameID[^>]*>([^<]+)<\/(?:saml:|)NameID>/);
  // `[^>]*` already matches whitespace, so a `\s*` directly in front of it is
  // redundant and ambiguous — the two quantifiers can split a run of spaces
  // in exponentially many ways, which is a polynomial/catastrophic
  // backtracking hazard on attacker-controlled SAMLResponse XML.
  const emailMatch = decoded.match(
    /Name="(?:email|mail|emailAddress)[^"]*"[^>]*>\s*<(?:saml:|)AttributeValue[^>]*>([^<]+)<\/(?:saml:|)AttributeValue>/i
  );

  const nameId = nameIdMatch?.[1]?.trim();
  const email = emailMatch?.[1]?.trim();

  if (!nameId) {
    res.status(401).json({ error: 'SAML assertion missing NameID' });
    return;
  }

  // Upsert surety_admin user — SAML SSO is restricted to surety_admin role (#308)
  const idpEntityId = cfg.entryPoint;
  const userEmail = email ?? `${nameId}@sso.tariffshield.io`;

  const existing = await pool.query(
    `SELECT id, email, role FROM users WHERE saml_subject_id = $1 AND idp_entity_id = $2`,
    [nameId, idpEntityId]
  );

  let userId: string;
  let userRole = 'surety_admin' as const;

  if (existing.rowCount && existing.rowCount > 0) {
    userId = existing.rows[0]!.id;
  } else {
    const inserted = await pool.query(
      `INSERT INTO users (email, password_hash, role, saml_subject_id, idp_entity_id, idp_provider)
       VALUES ($1, $2, 'surety_admin', $3, $4, $5)
       ON CONFLICT (email) DO UPDATE
         SET saml_subject_id = EXCLUDED.saml_subject_id,
             idp_entity_id   = EXCLUDED.idp_entity_id,
             idp_provider    = EXCLUDED.idp_provider
       RETURNING id, role`,
      [userEmail, '__saml__no_password__', nameId, idpEntityId, provider]
    );
    userId = inserted.rows[0]!.id;
    userRole = inserted.rows[0]!.role;
  }

  const sessionId = await createSession(
    userId,
    req.ip ?? undefined,
    req.get('user-agent') ?? undefined
  );
  const token = signToken({ id: userId, email: userEmail, role: userRole, sessionId });
  const relayState = req.body?.RelayState as string | undefined;

  // Redirect browser to frontend with token, or return JSON for API clients
  const accept = req.headers.accept ?? '';
  if (accept.includes('text/html') && relayState?.startsWith('/')) {
    res.redirect(`${relayState}?token=${encodeURIComponent(token)}`);
  } else {
    res.json({ token, user: { id: userId, email: userEmail, role: userRole } });
  }
});

// ── #1015: Accept Importer Team Member Invite ────────────────────────────────

const AcceptTeamInviteSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8).optional(),
});

authRouter.post('/team-invite/accept', async (req: Request, res: Response) => {
  const parse = AcceptTeamInviteSchema.safeParse(req.body);
  if (!parse.success) {
    res.status(400).json({ error: 'invalid input', target: 'body', details: parse.error.issues });
    return;
  }
  const { token, password } = parse.data;

  const tokenHash = createHash('sha256').update(token).digest('hex');

  const inviteRes = await pool.query(
    `SELECT tm.id, tm.importer_id, tm.email, tm.role, tm.status, tm.user_id
     FROM importer_team_members tm
     WHERE tm.invite_token_hash = $1 AND tm.status = 'pending'`,
    [tokenHash]
  );

  if (!inviteRes.rowCount) {
    res.status(404).json({ error: 'invalid or expired invite token' });
    return;
  }

  const invite = inviteRes.rows[0];

  try {
    let userId = invite.user_id;

    if (!userId) {
      const existingUser = await pool.query('SELECT id, email, role FROM users WHERE email = $1', [invite.email]);
      if (existingUser.rowCount) {
        userId = existingUser.rows[0].id;
      } else {
        if (!password) {
          res.status(400).json({ error: 'password required to create new team account' });
          return;
        }
        const pwHash = await hashPassword(password);
        const newUser = await pool.query(
          `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'importer') RETURNING id, email, role`,
          [invite.email, pwHash]
        );
        userId = newUser.rows[0].id;
      }
    }

    await pool.query(
      `UPDATE importer_team_members
       SET user_id = $1, status = 'active', accepted_at = NOW(), invite_token_hash = NULL
       WHERE id = $2`,
      [userId, invite.id]
    );

    const sessionId = await createSession(
      userId,
      req.ip ?? undefined,
      req.get('user-agent') ?? undefined
    );
    const accessToken = signToken({
      id: userId,
      email: invite.email,
      role: 'importer',
      sessionId,
      importerId: invite.importer_id,
    });
    const refreshToken = generateRefreshTokenPair(userId, req);
    await refreshToken.tokenPromise;

    res.json({
      token: accessToken,
      refreshToken: refreshToken.rawToken,
      user: { id: userId, email: invite.email, role: 'importer' },
      member: {
        id: invite.id,
        importerId: invite.importer_id,
        role: invite.role,
        status: 'active',
      },
    });
  } catch (err: any) {
    console.error('[auth] failed to accept team invite:', err);
    res.status(500).json({ error: 'failed to accept team invite' });
  }
});

// ── #1014: TOTP MFA Management & Helper Functions ─────────────────────────

function verifyTotpCode(secret: string | null, code: string): boolean {
  if (!secret || !code || code.length !== 6) return false;
  // RFC 6238 TOTP computation (30s window, HMAC-SHA1)
  const epoch = Math.floor(Date.now() / 1000 / 30);
  for (let delta = -1; delta <= 1; delta++) {
    const timeStep = epoch + delta;
    const buf = Buffer.alloc(8);
    buf.writeBigInt64BE(BigInt(timeStep), 0);
    const hmac = createHmac('sha1', Buffer.from(secret, 'hex')).update(buf).digest();
    const offset = hmac[hmac.length - 1]! & 0xf;
    const binary =
      ((hmac[offset]! & 0x7f) << 24) |
      ((hmac[offset + 1]! & 0xff) << 16) |
      ((hmac[offset + 2]! & 0xff) << 8) |
      (hmac[offset + 3]! & 0xff);
    const generated = (binary % 1000000).toString().padStart(6, '0');
    if (generated === code.trim()) return true;
  }
  return false;
}

async function verifyAndConsumeRecoveryCode(userId: string, code: string): boolean {
  const codeHash = createHash('sha256').update(code.trim()).digest('hex');
  const r = await pool.query(
    'DELETE FROM user_mfa_recovery_codes WHERE user_id = $1 AND code_hash = $2 RETURNING id',
    [userId, codeHash]
  );
  return (r.rowCount ?? 0) > 0;
}

// POST /auth/mfa/setup — Initiate MFA Enrollment
authRouter.post('/mfa/setup', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const secret = randomBytes(20).toString('hex');
  const otpauthUrl = `otpauth://totp/TariffShield:${encodeURIComponent(user.email)}?secret=${secret}&issuer=TariffShield`;

  // Generate 8 single-use backup recovery codes
  const recoveryCodes: string[] = [];
  const codeHashes: string[] = [];
  for (let i = 0; i < 8; i++) {
    const code = randomBytes(4).toString('hex').toUpperCase();
    recoveryCodes.push(code);
    codeHashes.push(createHash('sha256').update(code).digest('hex'));
  }

  // Save secret temporarily pending verification
  await pool.query('UPDATE users SET mfa_secret = $1 WHERE id = $2', [secret, user.id]);
  await pool.query('DELETE FROM user_mfa_recovery_codes WHERE user_id = $1', [user.id]);
  for (const hash of codeHashes) {
    await pool.query('INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [
      user.id,
      hash,
    ]);
  }

  res.json({ secret, otpauthUrl, recoveryCodes });
});

// POST /auth/mfa/enable — Verify initial code & activate MFA
authRouter.post('/mfa/enable', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const { code } = req.body || {};

  const u = await pool.query('SELECT mfa_secret FROM users WHERE id = $1', [user.id]);
  const secret = u.rows[0]?.mfa_secret;

  if (!verifyTotpCode(secret, String(code))) {
    res.status(400).json({ error: 'invalid verification code' });
    return;
  }

  await pool.query('UPDATE users SET mfa_enabled = true WHERE id = $1', [user.id]);
  res.json({ enabled: true, message: 'MFA successfully enrolled and enabled' });
});

// POST /auth/mfa/disable — Disable MFA after re-authenticating
authRouter.post('/mfa/disable', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const { password, code } = req.body || {};

  const u = await pool.query('SELECT password_hash, mfa_secret FROM users WHERE id = $1', [user.id]);
  if (!u.rowCount) {
    res.status(404).json({ error: 'user not found' });
    return;
  }

  const isPasswordOk = await verifyPassword(String(password), u.rows[0].password_hash);
  const isCodeOk = verifyTotpCode(u.rows[0].mfa_secret, String(code));

  if (!isPasswordOk || !isCodeOk) {
    res.status(401).json({ error: 'invalid password or MFA code for re-authentication' });
    return;
  }

  await pool.query(
    'UPDATE users SET mfa_enabled = false, mfa_secret = NULL WHERE id = $1',
    [user.id]
  );
  await pool.query('DELETE FROM user_mfa_recovery_codes WHERE user_id = $1', [user.id]);

  res.json({ disabled: true, message: 'MFA successfully disabled' });
});

// GET /auth/mfa/status — User MFA Status
authRouter.get('/mfa/status', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  const u = await pool.query('SELECT mfa_enabled FROM users WHERE id = $1', [user.id]);
  res.json({ mfaEnabled: Boolean(u.rows[0]?.mfa_enabled) });
});

// GET /auth/mfa/admin/review — Surety Admin MFA Security Review
authRouter.get('/mfa/admin/review', sessionLimiter, authMiddleware, async (req: Request, res: Response) => {
  const user = (req as AuthedRequest).user;
  if (user.role !== 'surety_admin') {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  const result = await pool.query(
    'SELECT id, email, role, mfa_enabled, created_at FROM users ORDER BY created_at DESC'
  );
  res.json({ users: result.rows });
});

