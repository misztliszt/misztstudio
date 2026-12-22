# Riscos do Miszt Studio

Última revisão geral: 2026-12-21 (correções ainda não lançadas). Auditoria anterior: 2026-11-24, em 5 lotes (versões 1.0.1 a 1.2.1).
Escala: probabilidade e impacto em **B**aixa, **M**édia ou **A**lta.

## Abertos

| # | Risco | Prob. | Impacto | Ação | Responsável | Revisão |
|---|---|---|---|---|---|---|
| 2 | **Cadeia de atualização depende só da conta do GitHub**: instalador sem assinatura e `scripts/release.cjs` publica a Release já visível antes de subir todos os arquivos. | B | A | Token com escopo mínimo e 2FA; criar a Release como rascunho e publicar só no fim; Electron Fuses. Pendente de confirmação. | Gabriel | 2026-11-24 |
| 3 | **Dependências Python sem versão fixa** (torch, demucs, pedalboard) instaladas na pasta de dados do usuário. | M | M | Fixar versões e hashes; limitar a versão máxima do Python. | Gabriel | 2026-11-24 |
| 5 | **Fluxos sem teste ao vivo**: microfone real + VB-CABLE, VRChat, gravação de tela com áudio do sistema, atualização automática e a *audição* do autotune e do limitador do DJ. Só testados por código e por testes numéricos. | M | M | Teste manual por quem tem o equipamento antes de cada Release. | Gabriel | 2026-11-24 |
| 6 | **Memória em projetos grandes**: elementos de vídeo/áudio já tocados ficam vivos até o clipe sair; `detectBeats` e `getPeaks` rodam na thread principal. | M | M | Pool de elementos por distância do cursor; mover análises para worker. | Gabriel | 2026-11-24 |
| 7 | **Empacotamento ainda não verificado no CI**: o passo `electron-builder --win --dir` foi adicionado ao `ci.yml`, mas o CI ainda não rodou no GitHub. O instalador NSIS segue só no `npm run dist` local. | M | M | Fazer o push e conferir o resultado do CI antes de fechar. | Gabriel | 2026-12-21 |
| 8 | **Sem ESLint**: comentários `eslint-disable react-hooks/exhaustive-deps` (em `App.tsx` e componentes) podem esconder fechamentos desatualizados. | M | B | Adicionar ESLint (dependência nova — pede confirmação) e revisar esses pontos. | Gabriel | 2026-11-24 |
| 9 | **Acessibilidade parcial**: clipes da timeline e a régua não têm operação por teclado. | A | M | Dar `role`/foco aos clipes e atalhos de mover/aparar. | Gabriel | 2026-11-24 |
| 10 | **Histórico de desfazer**: `checkpoint` pode criar passos idênticos e apagar o "refazer"; mudar só trilhas/formato num projeto vazio não conta como "alterado". | M | B | Checkpoint preguiçoso (só no primeiro `merge` que muda algo). | Gabriel | 2026-11-24 |
| 11 | **Decisões de design que contrariam a acessibilidade**: texto branco sobre o gradiente do botão primário (contraste ~2–4:1) e introdução de abertura que não pode ser pulada. | B | B | Dono decide: texto escuro (`--on-accent`) no botão e permitir pular a introdução. | Gabriel | 2026-11-24 |
| 12 | **Titular da licença/autor**: `package.json` diz "Miszt"; a regra do dono pede LICENSE proprietária em nome de Gabriel Felipe Andrade Lima. | B | M | Conferir o `LICENSE` e o campo `author` com o dono. | Gabriel | 2026-11-24 |
| 13 | **Mixdown para transcrição** (`audio:mixdown`) acumula tudo na memória e passa por IPC (≈ 460 MB para 2 h). | B | M | Gravar em arquivo temporário ou limitar a duração. | Gabriel | 2026-11-24 |
| 14 | **22 vulnerabilidades em dependências de desenvolvimento** (`npm audit`: 3 críticas, 15 altas, 4 moderadas); em produção, 0. | B | M | Atualizar para `electron-builder` 26 e `vitest` 5 (mudanças de versão maior). | Gabriel | 2026-12-21 |
| 15 | **Mudar a velocidade não move o áudio separado nem os stems** em outras trilhas: podem sair de sincronia. | M | M | Vincular os clipes derivados ou avisar o usuário. | Gabriel | 2026-12-21 |
| 16 | **Aparar pela direita não recalcula a rampa de volume** (só o corte pela esquerda e a divisão). | M | B | Aplicar o mesmo recálculo no corte pela direita. | Gabriel | 2026-12-21 |
| 17 | **Compressor da exportação é aproximado** (detector e tempos diferem da prévia). | A | B | Comparar de ouvido; processar em JS se a diferença incomodar. | Gabriel | 2026-12-21 |
| 18 | **Cópia de recuperação de versão anterior não libera as mídias** (falta o arquivo de liberações). | B | M | Avisar nas notas da versão; reimportar os arquivos. | Gabriel | 2026-12-21 |
| 19 | **Sem teste ao vivo das correções**: diálogo de pasta de rede, gravação, stems, VST3, legendas reais, yt-dlp e NAS. | M | M | Teste manual antes da próxima Release (ver também o risco 5). | Gabriel | 2026-12-21 |
| 20 | **Empacotamento local exige extrair o `winCodeSign` à mão** quando o Windows não permite criar links simbólicos (ver README). | M | B | Ativar o Modo de Desenvolvedor do Windows ou atualizar o `electron-builder`. | Gabriel | 2026-12-21 |

## Fechados na revisão de 2026-12-21

- Risco 4: a CSP não libera mais `cdn.jsdelivr.net`; o runtime do ONNX vai empacotado com o app.

## Fechados na auditoria

- Electron 33 sem suporte: atualizado para o 45.5.0, com versão fixada (1.2.1).
- Perda de dados por gravação não atômica, fechar sem salvar, `.edproj` inválido e mídia movida (1.0.1).
- Leitura de arquivos arbitrários pelo `media://`, IPC sem validação, injeção de opções no yt-dlp, filtros do FFmpeg alimentados por dados do projeto, carga de plugins arbitrários (1.0.2).
- Processos órfãos ao sair, instância duplicada, corridas no microfone ao vivo, desafino do autotune, estouro no master do DJ (1.0.3).
- Timeline pesada, exportação que congelava a janela, caches parciais (1.1.0).
- Diálogos e controles sem acessibilidade básica (1.2.0).
