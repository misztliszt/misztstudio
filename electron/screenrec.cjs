// Arquivo que recebe os pedaços da gravação de tela. Um erro de disco fica guardado em `error`
// (sem ouvinte de 'error', o Node derrubaria o programa) e o que já foi gravado permanece.

const fs = require('node:fs')
const { finished } = require('node:stream')

function openSink(file) {
  const stream = fs.createWriteStream(file)
  const sink = {
    error: null,
    write(data) {
      return new Promise((resolve, reject) => {
        if (sink.error) return reject(sink.error)
        stream.write(data, (err) => (err ? reject(err) : resolve()))
      })
    },
    close: () => done,
  }
  stream.on('error', (err) => (sink.error = err))
  const done = new Promise((resolve) => finished(stream, () => resolve()))
  sink.close = () => {
    if (!sink.error) stream.end()
    return done
  }
  return sink
}

module.exports = { openSink }
