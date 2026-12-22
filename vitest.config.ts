import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 120000,
    // Os beforeAll geram mídia com o FFmpeg; o padrão de 10 s estoura em máquina lenta.
    hookTimeout: 120000,
  },
})
