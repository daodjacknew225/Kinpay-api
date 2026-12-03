/**
 * Vérification des images téléversées (logos des devises, photos des comptes) : le contenu doit
 * correspondre au type annoncé (signature du fichier), pas seulement à l'en-tête Content-Type.
 */

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';

export const IMAGE_EXTENSIONS: Record<ImageType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

const TYPE_BY_EXTENSION: Record<string, ImageType> = Object.fromEntries(
  Object.entries(IMAGE_EXTENSIONS).map(([type, ext]) => [ext, type as ImageType]),
);

function startsWith(body: Buffer, bytes: number[], offset = 0): boolean {
  return bytes.every((b, i) => body[offset + i] === b);
}

/** Le contenu correspond-il au type annoncé ? Un SVG ne doit contenir ni script ni lien externe. */
export function imageContentMatches(type: ImageType, body: Buffer): boolean {
  switch (type) {
    case 'image/png':
      return startsWith(body, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return startsWith(body, [0xff, 0xd8, 0xff]);
    case 'image/webp':
      return (
        startsWith(body, [0x52, 0x49, 0x46, 0x46]) && startsWith(body, [0x57, 0x45, 0x42, 0x50], 8)
      );
    case 'image/svg+xml': {
      const text = body.toString('utf8');
      return (
        /<svg[\s>]/i.test(text) &&
        !/<script|<foreignObject|\son[a-z]+\s*=|javascript:|(?:xlink:)?href\s*=\s*["'](?!#)/i.test(
          text,
        )
      );
    }
  }
}

/**
 * Type de l'image reçue si elle est acceptable (type autorisé, taille, contenu conforme), sinon null.
 */
export function acceptedImageType<T extends ImageType>(
  contentType: string | undefined,
  body: unknown,
  allowed: readonly T[],
  maxBytes: number,
): T | null {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase() as T;
  if (
    !allowed.includes(type) ||
    !Buffer.isBuffer(body) ||
    body.length === 0 ||
    body.length > maxBytes ||
    !imageContentMatches(type, body)
  ) {
    return null;
  }
  return type;
}

export function imageTypeOfKey(key: string): ImageType | null {
  return TYPE_BY_EXTENSION[key.split('.').pop() ?? ''] ?? null;
}
