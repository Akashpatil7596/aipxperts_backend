import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { httpContext, reflectorWith } from '../access/testing.js';
import { IS_PUBLIC_KEY } from '../common/decorators.js';
import type { AppRequest } from '../common/request-context.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

const jwt = new JwtService({
  secret: 'test-secret-that-is-at-least-32-bytes!',
});

function guard(isPublic = false) {
  return new JwtAuthGuard(reflectorWith({ [IS_PUBLIC_KEY]: isPublic }), jwt);
}

describe('JwtAuthGuard', () => {
  it('lets @Public() routes through without a token', async () => {
    await expect(
      guard(true).canActivate(httpContext({ headers: {} })),
    ).resolves.toBe(true);
  });

  it('rejects a request without a bearer token', async () => {
    await expect(
      guard().canActivate(httpContext({ headers: {} })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token signed with another secret', async () => {
    const forged = new JwtService({
      secret: 'another-secret-also-at-least-32-bytes',
    }).sign({
      sub: 'u1',
      tenantId: null,
      isSuperAdmin: true,
    });
    const request = { headers: { authorization: `Bearer ${forged}` } };
    await expect(
      guard().canActivate(httpContext(request)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an expired token', async () => {
    const expired = jwt.sign(
      { sub: 'u1', tenantId: null, isSuperAdmin: false },
      { expiresIn: -10 },
    );
    const request = { headers: { authorization: `Bearer ${expired}` } };
    await expect(
      guard().canActivate(httpContext(request)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('attaches the claims of a valid token to the request', async () => {
    const token = jwt.sign({ sub: 'u1', tenantId: 't1', isSuperAdmin: false });
    const request: Partial<AppRequest> = {
      headers: { authorization: `Bearer ${token}` },
    };
    await expect(guard().canActivate(httpContext(request))).resolves.toBe(true);
    expect(request.user).toEqual({
      sub: 'u1',
      tenantId: 't1',
      isSuperAdmin: false,
    });
  });
});
