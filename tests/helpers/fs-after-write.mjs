// Preloaded into a dev server (node --import): for the rest of the tick in which a write renames
// a file onto AFTER_WRITE_FILE, reads of that file return AFTER_WRITE_TEXT, as if another program
// wrote it in between.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const target = process.env.AFTER_WRITE_FILE, text = process.env.AFTER_WRITE_TEXT
let swapped = false
const rename = fs.renameSync, read = fs.readFileSync
fs.renameSync = function (from, to) {
    const r = rename.apply(this, arguments)
    if (target && String(to).endsWith(target)) { swapped = true; setImmediate(() => { swapped = false }) }
    return r
}
fs.readFileSync = function (file, enc) {
    if (swapped && String(file).endsWith(target)) return enc ? text : Buffer.from(text)
    return read.apply(this, arguments)
}
syncBuiltinESMExports()
