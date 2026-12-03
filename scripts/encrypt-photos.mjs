import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.resolve(process.env.PHOTO_SOURCE_DIR || path.join(root, 'private-assets', 'photos'));
const outputDir = path.join(root, 'public', 'private-photos');
const passphrase = process.env.PHOTO_PASSPHRASE;
const iterations = 310000;

if (!passphrase || passphrase.length < 12) {
  throw new Error('Set PHOTO_PASSPHRASE to a password with at least 12 characters.');
}

const files = (await readdir(sourceDir))
  .filter((file) => file.toLowerCase().endsWith('.jpg'))
  .sort((first, second) => {
    const firstOrder = first === 'top.jpg' ? 0 : Number.parseInt(first, 10);
    const secondOrder = second === 'top.jpg' ? 0 : Number.parseInt(second, 10);
    return firstOrder - secondOrder;
  });

if (files.length === 0) {
  throw new Error(`No JPG photos found in ${sourceDir}`);
}

const salt = randomBytes(16);
const key = pbkdf2Sync(passphrase, salt, iterations, 32, 'sha256');
const photos = [];

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

for (const [index, file] of files.entries()) {
  const iv = randomBytes(12);
  const source = await readFile(path.join(sourceDir, file));
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(source), cipher.final(), cipher.getAuthTag()]);
  const encryptedFile = `${String(index).padStart(2, '0')}.bin`;

  await writeFile(path.join(outputDir, encryptedFile), encrypted);
  photos.push({
    file: encryptedFile,
    iv: iv.toString('base64'),
    type: 'image/jpeg'
  });
}

const manifest = {
  version: 1,
  algorithm: 'AES-256-GCM',
  kdf: {
    name: 'PBKDF2',
    hash: 'SHA-256',
    iterations,
    salt: salt.toString('base64')
  },
  photos
};

await writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Encrypted ${photos.length} photos into ${path.relative(root, outputDir)}`);
