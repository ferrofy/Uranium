const fs = require('node:fs')
const path = require('node:path')
const { Resvg } = require('@resvg/resvg-js')

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const MAX_ICON_BYTES = 20 * 1024 * 1024

async function generateIcons(sourceArg) {
  const logoDir = path.join(REPO_ROOT, 'Images', 'Logo')
  const publicDir = path.join(REPO_ROOT, 'public')
  const source = path.resolve(sourceArg || path.join(logoDir, 'uranium-ore-tile.png'))
  const lower = source.toLowerCase()
  const ext = lower.endsWith('.png')
    ? 'png'
    : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'jpeg'
      : ''
  if (!ext) throw Error('Icon source must be a .png, .jpg, or .jpeg file.')
  const stat = fs.lstatSync(source, { throwIfNoEntry: false })
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
    throw Error('Icon source file not found: ' + source)
  }
  if (stat.size > MAX_ICON_BYTES) {
    throw Error('Icon source exceeds 20 MB limit.')
  }
  fs.mkdirSync(logoDir, { recursive: true })
  fs.mkdirSync(publicDir, { recursive: true })
  const encoded = fs.readFileSync(source).toString('base64')
  const wrap =
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">' +
    '<image href="data:image/' +
    ext +
    ';base64,' +
    encoded +
    '" width="512" height="512" preserveAspectRatio="xMidYMid meet"/>' +
    '</svg>'
  const png512 = new Resvg(wrap, { fitTo: { mode: 'width', value: 512 } }).render().asPng()
  fs.writeFileSync(path.join(logoDir, 'uranium.png'), png512)
  const { default: toIco } = await import('png-to-ico')
  const sizes = [256, 128, 64, 48, 32, 24, 16]
  const icons = sizes.map((value) => new Resvg(wrap, { fitTo: { mode: 'width', value } }).render().asPng())
  fs.writeFileSync(path.join(publicDir, 'uranium.png'), icons[0])
  fs.writeFileSync(path.join(logoDir, 'uranium.ico'), await toIco(icons))
}

if (require.main === module) {
  generateIcons(process.argv[2]).catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
}

module.exports = { generateIcons }
