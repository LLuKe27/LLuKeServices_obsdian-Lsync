# Manual GitHub Vault Sync

Plugin para Obsidian (**Desktop e Mobile** — Windows, macOS, Linux, Android e iOS/iPadOS) para sincronização **100% manual, segura e determinística** do cofre com um repositório privado no GitHub, usando apenas a API REST oficial do GitHub sobre o `requestUrl` nativo do Obsidian (sem binário `git` local e sem dependências Node.js).

- **ID do plugin:** `manual-github-vault-sync`
- **Versão:** `1.0.0` (mínimo Obsidian `1.5.0`, `isDesktopOnly: false`)
- **Autor:** [LLuKe](https://github.com/LLuKe27)

---

## Visão Geral e Premissas de Segurança

Este plugin foi projetado para evitar sincronizações silenciosas, corrupção de notas ou vazamento de credenciais:

- **Zero automação em segundo plano:** não existem timers (`setInterval` / `registerInterval`), listeners de alteração de arquivo (`vault.on(...)`) nem sincronização ou chamadas de rede na inicialização (`onload()` / `onLayoutReady()`). Pull e Push só acontecem quando você aciona explicitamente um comando ou botão.
- **Comunicação restrita à API oficial do GitHub:** todas as requisições passam pelo guardião de origem (`assertAllowedUrl`), permitindo chamadas **exclusivamente** para `https://api.github.com` via `requestUrl` nativo do Obsidian (compatível com Desktop, Android e iOS/iPadOS).
- **Bloqueio absoluto (*hardcoded*) de arquivos sensíveis e metadados:** os caminhos abaixo nunca são enviados nem sobrescritos pela sincronização, mesmo que `Sincronizar pasta .obsidian/` esteja ativado ou que os padrões de exclusão sejam editados:
  - `.obsidian/plugins/manual-github-vault-sync/data.json` (onde fica salvo o PAT)
  - `.obsidian/plugins/manual-github-vault-sync/sync-state.json` (estado do último commit e hashes sincronizados)
  - `.obsidian/plugins/manual-github-vault-sync/sync-state.corrupt.json` (backup automático caso `sync-state.json` fique corrompido)
  - `.git` e `.git/*`
  *(Caso o cofre utilize uma pasta de configuração diferente de `.obsidian`, as regras acompanham automaticamente o `configDir` configurado no Obsidian.)*
- **Sanitização de token em logs e erros:** qualquer ocorrência do token (em texto puro ou URL-encoded) em mensagens de erro da API ou de rede é substituída automaticamente por `[REDACTED]`.
- **Proteção contra colisão de nomes e caracteres inválidos:** caminhos com colisão de maiúsculas/minúsculas (`case-collision`), caracteres/nomes reservados inválidos no Windows ou nomes Unicode não normalizados em NFC são ignorados com aviso (e listados no modal de status), sem interromper o restante da sincronização.
- **Exclusões padrão de sistema e dispositivo:** arquivos de workspace (`.obsidian/workspace`, `.obsidian/workspace.json`), `data.json` de outros plugins (`.obsidian/plugins/*/data.json`) e lixo de sistema operacional (`.DS_Store`, `._*`, `Thumbs.db`, `desktop.ini`, `*.tmp`, `.trash/*`, `.Trash/*`) são ignorados por padrão.

---

## Configuração do Repositório Privado e Fine-grained PAT (Escopo Mínimo)

### 1. Criar o repositório privado no GitHub

1. No GitHub, crie um repositório **Private** exclusivo para o seu cofre (por exemplo, `meu-cofre-obsidian`).
2. Ele pode começar completamente vazio ou já conter uma branch inicial (ex.: `main`). Se estiver vazio, o primeiro **Push** inicializa o repositório automaticamente.

### 2. Gerar um Fine-grained Personal Access Token (PAT)

1. Acesse no GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Defina o nome e a validade do token e selecione o **Resource owner** dono do repositório privado.
3. Em **Repository access**, selecione **`Only select repositories`** e escolha **apenas** o repositório privado do cofre.
4. Em **Repository permissions**, conceda apenas o escopo mínimo necessário:
   - **`Contents`**: **`Read and write`**
   - **`Metadata`**: **`Read-only`** *(selecionado automaticamente pelo GitHub)*
   - Todas as demais permissões: **`No access`**
5. Gere o token (`github_pat_...`) e guarde-o com segurança para colar nas configurações do plugin em cada dispositivo.

### 3. Configurar e validar no Obsidian

Abra **Configurações → Plugins da comunidade → Manual GitHub Vault Sync** e preencha:

| Campo | Descrição |
| --- | --- |
| **GitHub Owner** | Usuário ou organização proprietária do repositório privado no GitHub. |
| **Repository Name** | Nome do repositório privado no GitHub. |
| **Branch** | Branch alvo para Pull e Push (padrão: `main`). |
| **Fine-grained PAT** | Token pessoal `github_pat_...` (campo mascarado; armazenado apenas localmente em `data.json` e nunca sincronizado). |
| **Sincronizar pasta .obsidian/** | Opcional (desativado por padrão). Quando ativado, sincroniza configurações, temas e snippets da pasta de configuração, mantendo bloqueados `workspace`, `workspace.json`, `plugins/*/data.json`, `sync-state.json` e `sync-state.corrupt.json`. |
| **Pastas/Padrões Excluídos** | Padrões glob separados por vírgula ou quebra de linha (padrão: `.obsidian/workspace.json, .trash/*`). As regras de segurança (`.git`, `data.json`, `sync-state.json`, `sync-state.corrupt.json`) permanecem sempre ativas. |

Por fim, na seção **Diagnóstico de Conexão**, clique em **`Testar Conexão & Permissões`**. O diagnóstico valida a autenticação, confirma se o token tem permissão de escrita (`Contents: Read and write`), informa se a branch existe ou se o repositório está vazio e exibe o hash curto do commit `HEAD`.

---

## Fluxo Diário de Uso

Não existe sincronização automática. Adote o ciclo manual **Pull → edição → Push**:

### 1. Início da sessão (PC ou celular): **Pull**

Antes de editar notas em um dispositivo, baixe as alterações do GitHub:

- Pela Paleta de Comandos (`Ctrl/Cmd + P`): **`Manual GitHub Sync: Pull (Baixar alterações do GitHub)`**
- Ou pela barra lateral (*ribbon*): ícone de nuvem para baixo (`download-cloud`, tooltip *Manual GitHub Sync: Pull*)

O plugin executa uma comparação *three-way* entre os arquivos locais, o estado salvo em `sync-state.json` e a árvore remota no GitHub, baixando todos os arquivos necessários antes de gravar no cofre.

### 2. Inspeção offline (a qualquer momento): **Status**

Para conferir o que mudou localmente desde a última sincronização **sem fazer chamadas de rede**:

- Pela Paleta de Comandos (`Ctrl/Cmd + P`): **`Manual GitHub Sync: Verificar Status / Diff Local`**
- Ou clicando no indicador da barra de status no rodapé (ex.: `✓ Atualizado`)

O modal **Status Local do Cofre** lista separadamente arquivos **Criados**, **Modificados**, **Removidos**, a contagem de arquivos **Sem alterações** e eventuais itens **Ignorados por segurança**.

### 3. Fim da sessão: **Push**

Ao concluir suas edições no dispositivo, envie as alterações para o GitHub:

- Pela Paleta de Comandos (`Ctrl/Cmd + P`): **`Manual GitHub Sync: Push (Enviar alterações para o GitHub)`**
- Ou pela barra lateral (*ribbon*): ícone de nuvem para cima (`upload-cloud`, tooltip *Manual GitHub Sync: Push*)

**Trava Fast-Forward:** antes de atualizar a branch remota, o Push verifica se o `HEAD` no GitHub ainda é o mesmo `lastSyncedCommitSha` registrado localmente (e também trata rejeições `non-fast-forward` da API). Se outro dispositivo enviou commits mais recentes que você ainda não baixou, o Push é bloqueado com um aviso pedindo para executar o **Pull** primeiro — impedindo sobrescritas silenciosas no repositório.

Quando há alterações locais e o repositório está em estado Fast-Forward, o plugin cria um commit único (`vault sync [desktop|mobile]: YYYY-MM-DD HH:mm` em UTC) contendo adições, modificações e remoções. Se o repositório remoto ainda estiver vazio, o primeiro arquivo é criado via Contents API e os demais seguem em commit atômico via Git Data API.

### Resolução de Conflitos (durante o Pull)

Um conflito ocorre quando o mesmo arquivo foi modificado tanto localmente quanto remotamente desde o último commit sincronizado (ou criado em ambos os lados com conteúdos diferentes):

- **Arquivos de texto (`.md`, `.txt`, `.json`, `.css`, etc.):** abre o modal interativo **Conflito de Sincronização** com diff linha a linha (`-` local / `+` remoto) e visualização lado a lado (*Local (este dispositivo)* vs *Remoto (GitHub)*), oferecendo três opções:
  - **`Manter Local`**: mantém a versão do dispositivo atual.
  - **`Sobrescrever com Remoto`**: substitui o arquivo local pela versão do GitHub.
  - **`Salvar Ambos`**: mantém o arquivo local original e grava a versão do GitHub ao lado com o sufixo `.conflict-remote.<ext>` (ou `.conflict-remote-2.<ext>`, etc., se já existir). *Fechar o modal sem escolher uma ação aplica `Salvar Ambos` por segurança.*
- **Arquivos binários (imagens, PDFs, áudios, etc.):** o arquivo local é preservado e a versão remota é salva automaticamente ao lado com o sufixo `.conflict-remote.<ext>` (ex.: `foto.conflict-remote.png`), evitando perda de dados.
- **Modificado localmente e removido remotamente:** a versão local é preservada e um aviso é exibido.

---

## Compilação e Instalação Local (`dist/manual-github-vault-sync/`)

### 1. Gerar os artefatos de distribuição

Pré-requisitos: **Node.js** (com `npm`). Na raiz do repositório, execute (no Windows PowerShell 5.1, use `;` entre os comandos):

```powershell
npm install; npm run build; npm run audit:bundle; npm run package:dist
```

*(Em bash/zsh no macOS ou Linux, você também pode usar `&&` no lugar de `;`.)*

Ao final, a pasta `dist/manual-github-vault-sync/` conterá **exatamente** os 3 arquivos necessários para instalar o plugin no Obsidian:

- `main.js`
- `manifest.json`
- `styles.css`

### 2. Instalação no Desktop (Windows / macOS / Linux)

1. Copie a pasta `dist/manual-github-vault-sync/` para `<Cofre>/.obsidian/plugins/manual-github-vault-sync/`.
2. Confirme que os arquivos `main.js`, `manifest.json` e `styles.css` estão diretamente dentro dessa pasta.
3. No Obsidian, abra **Configurações → Plugins da comunidade** (ative os plugins da comunidade caso ainda não estejam habilitados).
4. Clique em **Recarregar** e ative **Manual GitHub Vault Sync**.

### 3. Instalação no Android

1. Conecte o celular ao computador via **cabo USB (modo transferência de arquivos / MTP)** ou utilize um gerenciador de arquivos no Android com a opção de exibir **arquivos/pastas ocultas** ativada (para visualizar `.obsidian`).
2. Copie a pasta `manual-github-vault-sync/` (ou compacte-a em `.zip` e extraia no aparelho) para:
   `<Cofre>/.obsidian/plugins/manual-github-vault-sync/`
3. Certifique-se de que `main.js`, `manifest.json` e `styles.css` estão dentro de `<Cofre>/.obsidian/plugins/manual-github-vault-sync/`.
4. Feche e reabra o Obsidian no Android, acesse **Configurações → Plugins da comunidade** e ative **Manual GitHub Vault Sync**.

### 4. Instalação no iOS / iPadOS

- **Opção A — Via iCloud Drive:**
  1. No Finder (macOS) ou no app **Arquivos** (iOS/iPadOS), copie a pasta `manual-github-vault-sync/` para:
     `iCloud Drive/Obsidian/<Cofre>/.obsidian/plugins/manual-github-vault-sync/`
  2. Aguarde a sincronização do iCloud concluir o download dos 3 arquivos (`main.js`, `manifest.json` e `styles.css`).
- **Opção B — Armazenamento local (sem iCloud):**
  1. Compacte a pasta `manual-github-vault-sync/` em um arquivo `.zip` e envie-a para o iPhone/iPad (AirDrop, app Arquivos, etc.).
  2. No app **Arquivos**, mova o `.zip` para `No meu iPhone/Obsidian/<Cofre>/.obsidian/plugins/` (ou `No meu iPad/Obsidian/<Cofre>/.obsidian/plugins/`) e toque no `.zip` para descompactar.
  3. Confirme que a estrutura final ficou `<Cofre>/.obsidian/plugins/manual-github-vault-sync/{main.js,manifest.json,styles.css}`.

Depois, abra o Obsidian no iOS/iPadOS, acesse **Configurações → Plugins da comunidade** e ative **Manual GitHub Vault Sync**.

---

## Comandos de Desenvolvimento e Verificação

| Script | O que executa |
| --- | --- |
| `npm run typecheck` | Verificação estrita de tipos TypeScript (`tsc --noEmit`). |
| `npm test` | Suíte de testes unitários e de integração com Vitest (`vitest run`). |
| `npm run dev` | Compilação em modo watch via esbuild com sourcemap inline (`node esbuild.config.mjs`). |
| `npm run build` | Bundle de produção minificado/tree-shaken em `main.js` (`node esbuild.config.mjs production`). |
| `npm run audit:bundle` | Audita `main.js` garantindo zero imports built-in do Node.js (`fs`, `path`, `child_process`, `crypto`, `http`, `https`, `os`, `stream`, `buffer`, `node:*`) e que todas as URLs literais apontam exclusivamente para `https://api.github.com`. |
| `npm run package:dist` | Gera a pasta limpa `dist/manual-github-vault-sync/` contendo somente `main.js`, `manifest.json` e `styles.css`. |
