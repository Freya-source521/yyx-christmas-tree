import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.resolve(process.env.PHOTO_SOURCE_DIR || path.join(root, 'private-assets', 'photos'));
const outputDir = path.join(root, 'public', 'private-photos');
const passphrase = process.env.PHOTO_PASSPHRASE;
const iterations = 1000000;

if (!passphrase || passphrase.length < 6) {
  throw new Error('Set PHOTO_PASSPHRASE to a password with at least 6 characters.');
}

if (passphrase.length < 12) {
  console.warn('Warning: this passphrase is short and provides limited brute-force resistance.');
}

const files = (await readdir(sourceDir))
  .filter((file) => /\.(jpe?g|webp)$/i.test(file))
  .sort((first, second) => {
    const firstOrder = first.startsWith('top.') ? 0 : Number.parseInt(first, 10);
    const secondOrder = second.startsWith('top.') ? 0 : Number.parseInt(second, 10);
    return firstOrder - secondOrder;
  });

if (files.length === 0) {
  throw new Error(`No JPG or WebP photos found in ${sourceDir}`);
}

const salt = randomBytes(16);
const key = pbkdf2Sync(passphrase, salt, iterations, 32, 'sha256');
const photos = [];
const bundleChunks = [];
let offset = 0;

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

for (const file of files) {
  const iv = randomBytes(12);
  const source = await readFile(path.join(sourceDir, file));
  const type = path.extname(file).toLowerCase() === '.webp' ? 'image/webp' : 'image/jpeg';
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(source), cipher.final(), cipher.getAuthTag()]);
  bundleChunks.push(encrypted);
  photos.push({
    iv: iv.toString('base64'),
    type,
    offset,
    length: encrypted.length
  });
  offset += encrypted.length;
}

const checkIv = randomBytes(12);
const checkCipher = createCipheriv('aes-256-gcm', key, checkIv);
const checkValue = Buffer.concat([
  checkCipher.update('YYX_PRIVATE_GALLERY_V1', 'utf8'),
  checkCipher.final(),
  checkCipher.getAuthTag()
]);

const manifest = {
  version: 1,
  bundleId: createHash('sha256').update(Buffer.concat(bundleChunks)).digest('hex').slice(0, 16),
  algorithm: 'AES-256-GCM',
  kdf: {
    name: 'PBKDF2',
    hash: 'SHA-256',
    iterations,
    salt: salt.toString('base64')
  },
  check: {
    iv: checkIv.toString('base64'),
    data: checkValue.toString('base64')
  },
  photos
};

await writeFile(path.join(outputDir, 'photos.bin'), Buffer.concat(bundleChunks));
await writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Encrypted ${photos.length} photos into ${path.relative(root, outputDir)}/photos.bin`);
