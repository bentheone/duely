import { hashPassword, verifyPassword } from '../src/common/crypto';

describe('password hashing', () => {
  test('scrypt hash verifies the right password only, and salts each hash', async () => {
    const h = await hashPassword('correct horse');
    expect(h.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(h).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('wrong horse', h)).toBe(false);
    expect(await hashPassword('correct horse')).not.toBe(h);
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
  });
});
