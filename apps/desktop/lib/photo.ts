/**
 * A chosen photo, made small enough to save. Phones take pictures of several
 * megabytes; the server takes up to 750 KB, and forms show them at 80 pixels.
 */
const LONGEST_SIDE = 640

export async function readPhoto(file: File): Promise<string> {
  // Turned the right way up, as the camera recorded it.
  const picture = await createImageBitmap(file, { imageOrientation: 'from-image' })
    .catch(() => { throw new Error('This file can’t be read as a photo. Choose a JPG or PNG picture.') })
  const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(picture.width * scale))
  canvas.height = Math.max(1, Math.round(picture.height * scale))
  const paper = canvas.getContext('2d')!
  // JPEG has no transparency: without this, see-through parts turn black.
  paper.fillStyle = '#fff'
  paper.fillRect(0, 0, canvas.width, canvas.height)
  paper.drawImage(picture, 0, 0, canvas.width, canvas.height)
  picture.close()
  return canvas.toDataURL('image/jpeg', 0.85)
}
