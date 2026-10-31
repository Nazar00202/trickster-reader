import * as pdfjsLib from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

export { pdfjsLib }

export async function openPdf(blob) {
  const data = new Uint8Array(await blob.arrayBuffer())
  return pdfjsLib.getDocument({ data }).promise
}

export async function readPdfMeta(blob, fileName) {
  const pdf = await openPdf(blob)
  let title = ''
  let author = ''
  try {
    const { info } = await pdf.getMetadata()
    title = (info?.Title || '').trim()
    author = (info?.Author || '').trim()
  } catch { /* без метаданих */ }
  if (!title) title = fileName.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ')

  // перша сторінка як обкладинка
  let coverBlob = null
  try {
    const page = await pdf.getPage(1)
    const vp0 = page.getViewport({ scale: 1 })
    const scale = 360 / vp0.width
    const vp = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(vp.width)
    canvas.height = Math.round(vp.height)
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise
    coverBlob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85))
  } catch { /* нема обкладинки */ }
  const pages = pdf.numPages
  pdf.destroy()
  return { title, author, coverBlob, pages }
}
