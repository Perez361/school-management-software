// Where generated files (report PDFs) are kept.
//
// Production: Cloudflare R2 (D15), through its S3-compatible API.
// Without R2 settings: a folder on this machine. Fine for development and
// tests; on Render the disk is wiped at every deploy, so files made there
// before R2 is set up disappear (they can simply be generated again).
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

export interface FileStorage {
  /** 'r2' or 'disk', for the startup log. */
  readonly kind: 'r2' | 'disk'
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  /** The file, or null if there is none. */
  get(key: string): Promise<Uint8Array | null>
  remove(key: string): Promise<void>
}

/** Keys are made by the API (schools/<id>/…); refuse anything that could leave the folder. */
function checkKey(key: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(key) || key.includes('..')) throw new Error(`Bad storage key: ${key}`)
  return key
}

export function r2Storage(settings: { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string }): FileStorage {
  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${settings.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
  })
  return {
    kind: 'r2',
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: settings.bucket, Key: checkKey(key), Body: body, ContentType: contentType }))
    },
    async get(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: settings.bucket, Key: checkKey(key) }))
        return res.Body ? await res.Body.transformToByteArray() : null
      } catch (err) {
        if (err instanceof NoSuchKey || (err as { name?: string }).name === 'NoSuchKey') return null
        throw err
      }
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: settings.bucket, Key: checkKey(key) }))
    },
  }
}

export function diskStorage(dir: string): FileStorage {
  const root = path.resolve(dir)
  const fileFor = (key: string) => path.join(root, ...checkKey(key).split('/'))
  return {
    kind: 'disk',
    async put(key, body) {
      const file = fileFor(key)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, body)
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(fileFor(key)))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
    async remove(key) {
      await rm(fileFor(key), { force: true })
    },
  }
}

/** R2 when all four R2 settings are present, otherwise the local folder. */
export function storageFromConfig(config: {
  R2_ACCOUNT_ID?: string; R2_ACCESS_KEY_ID?: string; R2_SECRET_ACCESS_KEY?: string; R2_BUCKET?: string; STORAGE_DIR: string
}): FileStorage {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = config
  if (R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET) {
    return r2Storage({ accountId: R2_ACCOUNT_ID, accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY, bucket: R2_BUCKET })
  }
  return diskStorage(config.STORAGE_DIR)
}
