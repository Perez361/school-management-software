// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readPhoto } from '../lib/photo'

describe('choosing a photo', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const file = new File(['x'], 'kofi.jpg', { type: 'image/jpeg' })

  it.each([[4000, 3000, 640, 480], [600, 1200, 320, 640], [200, 100, 200, 100]])('makes %i × %i at most 640 on its longest side', async (width, height, w, h) => {
    vi.stubGlobal('createImageBitmap', async () => ({ width, height, close: () => {} }))
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: () => {}, drawImage } as unknown as null)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA')
    expect(await readPhoto(file)).toBe('data:image/jpeg;base64,AA')
    expect(drawImage.mock.calls[0].slice(1)).toEqual([0, 0, w, h])
  })

  it('says so when the file is not a picture', async () => {
    vi.stubGlobal('createImageBitmap', async () => { throw new DOMException('decode') })
    await expect(readPhoto(file)).rejects.toThrow('Choose a JPG or PNG picture')
  })
})
