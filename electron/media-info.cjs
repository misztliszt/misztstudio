// Regras puras sobre a mídia: tamanho como é exibido (rotação) e pedidos parciais (Range).


/** Largura e altura já considerando a rotação (o FFmpeg gira sozinho ao decodificar). Precisa de -show_streams. */
function displaySize(stream) {
  const side = (stream.side_data_list || []).find((d) => d.rotation !== undefined)
  const rotation = Number(side ? side.rotation : stream.tags && stream.tags.rotate) || 0
  const turned = Math.abs(Math.round(rotation / 90)) % 2 === 1
  return turned ? { width: stream.height, height: stream.width } : { width: stream.width, height: stream.height }
}

/** Cabeçalho Range → { start, end }, 'invalid' (responder 416) ou null (mandar o arquivo todo). */
function parseRange(header, size) {
  const m = header && /bytes=(\d*)-(\d*)/.exec(header)
  if (!m || (!m[1] && !m[2])) return null
  // "bytes=-500" são os últimos 500 bytes.
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return start >= size || start > end ? 'invalid' : { start, end }
}

module.exports = { displaySize, parseRange }
