import type { HotCue } from '../../dj'

/** O "Desfazer" de um hot cue apagado só vale na mesma faixa e se o pad continua vazio. */
export const canRestoreHotcue = (mediaId: string, loadedId: string | undefined, current: HotCue | null) => mediaId === loadedId && !current

/** A separação terminou porque o usuário cancelou (o processo principal responde "Cancelado"). */
export const isStemsCanceled = (err: unknown) => /(^|: )Cancelado$/.test(err instanceof Error ? err.message : String(err))
