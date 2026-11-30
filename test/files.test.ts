import request from 'supertest';
import { disconnectPrisma } from '../src/lib/prisma';
import { saveFile, signedFileUrl, storagePath } from '../src/lib/storage';
import { app } from './helpers';

afterAll(disconnectPrisma);

const KEY = 'kyc/test-submission/id-front.png';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

beforeAll(async () => {
  await saveFile(KEY, PNG);
});

describe('Documents privés par lien signé', () => {
  it('sert le fichier avec un lien valide, sans mise en cache', async () => {
    const { url, expiresIn } = signedFileUrl(KEY);
    expect(expiresIn).toBe(300);
    const res = await request(app).get(url);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.compare(res.body as Buffer, PNG)).toBe(0);
  });

  it('refuse un lien expiré', async () => {
    const { url } = signedFileUrl(KEY, Date.now() - 10 * 60_000);
    expect((await request(app).get(url)).status).toBe(403);
  });

  it('refuse une signature falsifiée ou absente', async () => {
    const { url } = signedFileUrl(KEY);
    expect((await request(app).get(url.replace(/signature=[^&]+/, 'signature=abc'))).status).toBe(
      403,
    );
    expect((await request(app).get(`/api/files/${KEY}`)).status).toBe(403);
  });

  it('refuse un lien signé pour un autre fichier', async () => {
    const { url } = signedFileUrl(KEY);
    const other = url.replace('id-front.png', 'selfie.png');
    expect((await request(app).get(other)).status).toBe(403);
  });

  it('refuse toute clé qui sortirait du dossier de stockage', () => {
    expect(() => storagePath('../.env')).toThrow();
    expect(() => storagePath('kyc/../../secret.png')).toThrow();
    expect(() => storagePath('/etc/passwd')).toThrow();
  });
});
