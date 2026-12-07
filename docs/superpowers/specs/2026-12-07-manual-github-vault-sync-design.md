# Especificação de Design: Manual GitHub Vault Sync

**Data:** 2026-12-07  
**Plugin ID:** `manual-github-vault-sync`  
**Repositório de Destino:** `https://github.com/LLuKe27/LLuKeServices_obsdian-Lsync.git`  
**Plataformas Alvo:** Obsidian Desktop (Windows, macOS, Linux) e Obsidian Mobile (Android, iOS/iPadOS)

---

## 1. Resumo e Objetivo

Criar o plugin pessoal **Manual GitHub Vault Sync** (`manual-github-vault-sync`) para sincronização manual, determinística e segura de um cofre Obsidian com um repositório privado no GitHub.

O projeto parte do clone auditado e enxugado do repositório base `giljae/obsidian-github-sync`, removendo toda a pilha de `isomorphic-git`, polyfills Node.js (`buffer`), fluxo OAuth/Device Flow amplo e rotinas de sincronização automática em segundo plano. Em seu lugar, o plugin utiliza exclusivamente chamadas diretas à **GitHub REST / Git Data API** através do método `requestUrl` nativo do Obsidian, autenticação restrita por **Fine-grained Personal Access Token (PAT)**, índice de estado local com hash **SHA-256** (Web Crypto API) e gatilhos explícitos de **Pull**, **Push** e **Status/Diff Local**.

O código-fonte do plugin residirá diretamente na **raiz** do repositório `LLuKeServices_obsdian-Lsync`, preservando o plano original de desenvolvimento em `docs/plano_de_desenvolvimento_obsidian_manual_github_sync.md` durante o scaffolding.

---

## 2. Restrições Globais e Segurança (Inegociáveis)

1. **Zero automação em segundo plano:**
   - É estritamente proibido registrar listeners de arquivo (`this.app.vault.on(...)`), timers recorrentes (`this.registerInterval(...)`, `setInterval`) ou disparar qualquer operação de rede/sincronização em `onload()` ou `app.workspace.onLayoutReady(...)`.
   - Toda operação de rede exige ação explícita do usuário (Command Palette, Ribbon Icon ou botão na aba de configurações).

2. **Zero dependências de runtime e compatibilidade Mobile estrita:**
   - O campo `dependencies` em `package.json` deve permanecer vazio/ausente (`isomorphic-git` e `buffer` completamente removidos).
   - O bundle final `main.js` (gerado via `esbuild` em formato `cjs`, alvo `es2018`) não pode conter imports/requires de módulos nativos do Node.js (`fs`, `path`, `child_process`, `crypto`, `http`, `https`, `os`, `stream`, `buffer`).

3. **Endpoint único permitido (`src/http.ts`):**
   - Toda requisição HTTP passa por `httpRequest` em `src/http.ts`, que chama `assertAllowedUrl(url)` antes de invocar `requestUrl`.
   - `assertAllowedUrl(url)` analisa `new URL(url)` e valida `parsed.origin === "https://api.github.com"`. Qualquer outra origem, protocolo ou URL relativa lança erro imediatamente antes de tocar a rede.
   - Zero telemetria, analytics, verificadores de atualização externos ou proxies OAuth.

4. **Exclusões hardcoded (`src/util/security.ts`):**
   - Os caminhos `${configDir}/plugins/manual-github-vault-sync/data.json`, `${configDir}/plugins/manual-github-vault-sync/sync-state.json`, `.git` e `.git/*` são bloqueados de forma absoluta em `getHardcodedIgnoredPaths(configDir)`.
   - Essa lista é aplicada tanto na varredura local quanto na filtragem da árvore remota no Pull, independentemente de `includeConfigDir` estar ativado ou de o usuário editar `excludePatterns`.

5. **Proteção contra vazamento de credenciais:**
   - `sanitizeErrorMessage(message, token)` substitui todas as ocorrências do PAT (literal e codificado via `encodeURIComponent`) por `"[REDACTED]"` antes de exibir `Notice`, atualizar `StatusBarItem` ou propagar erros.
   - O token nunca é gravado em `console.log`, `console.warn` ou `console.error`.

6. **Escopo mínimo do Fine-grained PAT:**
   - O usuário configura um PAT restrito exclusivamente ao repositório privado do cofre com permissões:
     - `Contents`: **Read and write**
     - `Metadata`: **Read-only**
     - Demais permissões: **No access**

---

## 3. Identidade e Metadados

### 3.1. `manifest.json`
```json
{
  "id": "manual-github-vault-sync",
  "name": "Manual GitHub Vault Sync",
  "version": "1.0.0",
  "minAppVersion": "1.5.0",
  "description": "Sincronização manual, segura e determinística do cofre Obsidian com um repositório privado no GitHub (Desktop e Mobile).",
  "author": "LLuKe",
  "authorUrl": "https://github.com/LLuKe27",
  "isDesktopOnly": false
}
```

### 3.2. `package.json`
- `name`: `"manual-github-vault-sync"`
- `version`: `"1.0.0"`
- `author`: `"LLuKe"`
- `dependencies`: nenhuma (omitido)
- `devDependencies`: `@types/node`, `esbuild`, `obsidian`, `tslib`, `typescript`, `vitest`
- `scripts`:
  - `dev`: `node esbuild.config.mjs`
  - `build`: `node esbuild.config.mjs production`
  - `test`: `vitest run`
  - `typecheck`: `tsc --noEmit`
  - `audit:bundle`: script Node que inspeciona `main.js` compilado e falha caso encontre `require("fs"|"path"|"child_process"|"crypto"|"http"|"https"|"os"|"stream"|"buffer")` (ou variantes `node:...`) ou URLs `https://` / `http://` externas a `https://api.github.com`.
  - `package:dist`: copia exclusivamente `main.js`, `manifest.json` e `styles.css` para `dist/manual-github-vault-sync/`.

---

## 4. Estratégia de Clone, Auditoria e Limpeza (Abordagem A)

1. Clonar `https://github.com/giljae/obsidian-github-sync` em pasta temporária de auditoria e remover o histórico `.git` original.
2. Aproveitar e auditar apenas os arquivos de infraestrutura e utilitários comprovados:
   - `esbuild.config.mjs`, `vitest.config.ts`, `tsconfig.json`, `.gitignore`
   - `src/util/exclude.ts` (matching glob seguro)
   - `src/util/path-safety.ts` (detecção de colisões de caixa, caracteres inválidos no Windows e nomes não-NFC)
   - `src/util/network.ts` (retry com backoff para erros transitórios)
   - `src/util/conflict-diff.ts` (cálculo de diff textual para exibição no modal de conflito)
   - `src/ui/status-bar.ts` (indicador visual na barra de status)
   - `tests/mocks/obsidian.ts` e `tests/setup.ts` (adaptados e ampliados para os novos contratos)
   - Estilos reutilizáveis de `styles.css` (adaptados para prefixo `.manual-github-vault-sync-*`)
3. Remover definitivamente todo código legado do upstream:
   - `src/auth/*`, `src/client-id.ts`, `src/buffer-shim.ts`
   - Todo o antigo `src/sync/*` (`git-sync.ts`, `git-http.ts`, `fs-adapter.ts`, `merge-store.ts`, `queue.ts`, `types.ts`)
   - Modais e utilitários de OAuth/seleção/reconciliação/adoção: `src/ui/device-flow-modal.ts`, `src/ui/repo-picker-modal.ts`, `src/ui/repo-picker-state.ts`, `src/ui/repo-row.ts`, `src/ui/reconcile-modal.ts`, `src/util/adopt.ts`, `src/util/reconcile.ts`, `src/util/repo-choice.ts`, `src/util/repo-filter.ts`, `src/util/repo-name.ts`
   - `docs/superpowers/*`, `docs/screenshots/*` e `.github/workflows/release.yml` antigos do upstream.
4. Inicializar repositório limpo (`git init -b main`) vinculado ao remoto `https://github.com/LLuKe27/LLuKeServices_obsdian-Lsync.git`.

---

## 5. Arquitetura de Módulos e Interfaces

### 5.1. `src/constants.ts`
- `PLUGIN_ID = "manual-github-vault-sync"`
- `PLUGIN_NAME = "Manual GitHub Vault Sync"`
- `GITHUB_API_BASE = "https://api.github.com"`
- `DEFAULT_BRANCH = "main"`
- `STATE_FILE_NAME = "sync-state.json"`
- `CORRUPT_STATE_FILE_NAME = "sync-state.corrupt.json"`
- `MAX_BLOB_CONCURRENCY = 4`

### 5.2. `src/types.ts`
Define os contratos compartilhados entre UI, motor de sync, cliente GitHub e persistência:
- `PluginSettings`:
  ```ts
  export interface PluginSettings {
    repoOwner: string;
    repoName: string;
    branch: string;
    githubToken: string;
    includeConfigDir: boolean;
    excludePatterns: string[];
  }
  ```
  `DEFAULT_SETTINGS`: `repoOwner: ""`, `repoName: ""`, `branch: "main"`, `githubToken: ""`, `includeConfigDir: false`, `excludePatterns: [".obsidian/workspace.json", ".trash/*"]`.
- `FileStateEntry`: `{ sha256: string; gitBlobSha: string; mtime: number; size: number }`
- `SyncState`: `{ lastSyncedCommitSha: string | null; lastSyncTimestamp: string | null; files: Record<string, FileStateEntry> }`
- `LocalFileSnapshot`: `{ path: string; sha256: string; mtime: number; size: number }`
- `RemoteTreeResult`: `{ commitSha: string; treeSha: string; files: Map<string, string>; truncated: boolean }`
- `DiffKind`: `"unchanged" | "local-created" | "local-modified" | "local-deleted" | "remote-created" | "remote-modified" | "remote-deleted" | "conflict"`
- `DiffEntry`: `{ path: string; kind: DiffKind; local?: LocalFileSnapshot; state?: FileStateEntry; remoteBlobSha?: string }`
- `LocalStatusSummary`: `{ created: string[]; modified: string[]; deleted: string[]; unchangedCount: number; skippedUnsafe: UnsafePath[] }`
- `ConflictResolutionChoice`: `"keep-local" | "use-remote" | "save-both"`
- `SyncStatus`: `"idle" | "pulling" | "pushing" | "conflict" | "error" | "testing"`
- `ConnectionTestResult`: `{ ok: boolean; status: number; repoFullName: string; canPush: boolean; branchExists: boolean; isEmptyRepo: boolean; headCommitSha: string | null; message: string }`
- `PullResult`: `{ status: "up-to-date" | "empty-repo" | "pulled"; commitSha: string | null; downloaded: number; deleted: number; conflictsResolved: number; conflictCopiesCreated: number; skippedUnsafe: UnsafePath[]; warnings: string[] }`
- `PushResult`: `{ status: "no-changes" | "pushed"; commitSha: string | null; uploaded: number; deleted: number; bootstrappedEmptyRepo: boolean; skippedUnsafe: UnsafePath[] }`

### 5.3. `src/http.ts` e `src/util/security.ts`
- `assertAllowedUrl(url: string): URL`: garante `origin === "https://api.github.com"`.
- `httpRequest(params: RequestUrlParam): Promise<RequestUrlResponse>`: valida URL via `assertAllowedUrl` e delega ao `requestUrl` do Obsidian.
- `sanitizeErrorMessage(message: string, token: string): string`: mascara o token em qualquer formato.
- `getHardcodedIgnoredPaths(configDir: string): string[]`: retorna `[`${configDir}/plugins/${PLUGIN_ID}/data.json`, `${configDir}/plugins/${PLUGIN_ID}/${STATE_FILE_NAME}`, `${configDir}/plugins/${PLUGIN_ID}/${CORRUPT_STATE_FILE_NAME}`, ".git", ".git/*"]`.
- `buildEffectiveExcludePatterns(configDir: string, includeConfigDir: boolean, userPatterns: string[]): string[]`: combina exclusões hardcoded, padrão da pasta `.obsidian` (se `includeConfigDir === false`), junk de SO e padrões informados pelo usuário.
- `parseExcludePatternsInput(raw: string): string[]` e `formatExcludePatternsInput(patterns: string[]): string`: conversão entre lista separada por vírgula na UI e array normalizado.

### 5.4. `src/github/api.ts`
Cliente REST + Git Data API com `Authorization: Bearer <PAT>`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28` e `GitHubApiError` tipado (`status`, `code`, `message` sanitizada):
- `testConnection(settings): Promise<ConnectionTestResult>`: chama `GET /repos/{owner}/{repo}` e verifica status `200`, `permissions.push`, e tenta `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` para detectar branch existente vs repositório vazio (`404`/`409`).
- `getBranchHead(config, branch): Promise<{ commitSha: string } | null>`: `GET /repos/{owner}/{repo}/git/ref/heads/{encodeURIComponent(branch)}`; retorna `null` em `409` (repositório vazio) ou `404` quando a branch ainda não existe.
- `getCommit(config, commitSha): Promise<{ sha: string; treeSha: string }>`: `GET /repos/{owner}/{repo}/git/commits/{commitSha}`.
- `getTreeRecursive(config, treeSha): Promise<{ files: Map<string, string>; truncated: boolean }>`: `GET /repos/{owner}/{repo}/git/trees/{treeSha}?recursive=1` filtrando apenas `node.type === "blob"`.
- `getBlob(config, blobSha): Promise<ArrayBuffer>`: `GET /repos/{owner}/{repo}/git/blobs/{blobSha}` decodificando Base64 para `ArrayBuffer`.
- `createBlob(config, contentBase64): Promise<string>`: `POST /repos/{owner}/{repo}/git/blobs` com `{ content: contentBase64, encoding: "base64" }`.
- `createTree(config, entries, baseTreeSha?): Promise<string>`: `POST /repos/{owner}/{repo}/git/trees` enviando `base_tree` (quando presente), `mode: "100644"`, `type: "blob"` e `sha` (ou `sha: null` para deleções).
- `createCommit(config, message, treeSha, parents): Promise<string>`: `POST /repos/{owner}/{repo}/git/commits`.
- `updateBranchRef(config, branch, commitSha): Promise<void>`: `PATCH /repos/{owner}/{repo}/git/refs/heads/{encodeURIComponent(branch)}` com `{ sha: commitSha, force: false }`. Em `422` (non-fast-forward), lança `GitHubApiError` com `code: "non-fast-forward"`.
- `createInitialFileViaContentsApi(config, path, contentBase64, message): Promise<{ commitSha: string; blobSha: string }>`: `PUT /repos/{owner}/{repo}/contents/{encodedPath}` usado exclusivamente quando o repositório remoto tem 0 commits (Git Data API rejeita `POST /git/blobs` em repositórios vazios no GitHub).

### 5.5. `src/sync/hash.ts`
- `sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string>`: usa `globalThis.crypto.subtle.digest("SHA-256", ...)`.
- `gitBlobSha1(bytes: ArrayBuffer | Uint8Array): Promise<string>`: calcula `SHA-1("blob " + bytes.byteLength + "\0" + bytes)` via `crypto.subtle.digest("SHA-1", ...)`, utilizado apenas no cenário de bootstrap sem `sync-state.json` para reconhecer arquivos locais idênticos aos remotos.
- `arrayBufferToBase64(buffer: ArrayBuffer): string`: conversão em blocos de 8192 bytes via `String.fromCharCode` + `btoa` (sem estourar call stack em anexos grandes).
- `base64ToArrayBuffer(base64: string): ArrayBuffer`: remove `\r` e `\n` do payload da GitHub API e decodifica com `atob` para `Uint8Array`.
- `isLikelyTextFile(path: string, bytes: Uint8Array): boolean`: verifica ausência de byte nulo `0x00` nos primeiros 8192 bytes e valida decodificação UTF-8 estrita (`new TextDecoder("utf-8", { fatal: true })`).
- `decodeUtf8(bytes: Uint8Array): string` e `encodeUtf8(text: string): Uint8Array`.

### 5.6. `src/sync/state-store.ts`
- Lê e grava `${configDir}/plugins/manual-github-vault-sync/sync-state.json` via `VaultPort` (`adapter.exists`, `adapter.read`, `adapter.write`).
- Se o arquivo não existir, retorna estado vazio (`lastSyncedCommitSha: null`, `lastSyncTimestamp: null`, `files: {}`).
- Se o JSON estiver corrompido ou fora do schema esperado, salva backup em `sync-state.corrupt.json`, retorna estado vazio e sinaliza aviso para o usuário sem apagar arquivos do cofre.

### 5.7. `src/sync/vault-scanner.ts`
- Varre arquivos do cofre (`vault.getFiles()`) e, se `includeConfigDir` estiver ativo, inclui recursivamente arquivos de `${configDir}` via `vault.adapter.list`.
- Aplica `buildEffectiveExcludePatterns` (sempre bloqueando os caminhos hardcoded).
- Aplica `findUnsafePaths`: caminhos com colisão de maiúsculas/minúsculas, caracteres inválidos no Windows ou normalização não-NFC são ignorados e reportados em `skippedUnsafe` sem interromper a sincronização.
- **Cache de hash por `mtime` e `size`:** se `syncState.files[path]` possuir o mesmo `mtime` e `size`, reutiliza o `sha256` em cache sem reler o disco; caso contrário, lê o binário e recalcula `sha256Hex`.

### 5.8. `src/sync/diff.ts`
- `computeLocalStatus(localFiles, syncState)`: função pura 100% offline que classifica os arquivos locais e entradas de `syncState` em `created`, `modified`, `deleted` e `unchangedCount`.
- `computeThreeWayDiff(localFiles, syncState, remoteFiles, resolveGitBlobSha?)`: função pura que compara **Estado Local Atual**, **Índice Local (`sync-state.json`)** e **Árvore Remota (`Git Tree`)**:
  - `Unchanged`: `localHash === state.sha256` e `remoteBlobSha === state.gitBlobSha`.
  - `local-created`: ausente no `state` e ausente no remoto.
  - `local-modified`: presente no `state`, `localHash !== state.sha256` e `remoteBlobSha === state.gitBlobSha`.
  - `local-deleted`: presente no `state`, ausente no local e `remoteBlobSha === state.gitBlobSha`.
  - `remote-created`: ausente no `state`, ausente no local e presente no remoto.
  - `remote-modified`: presente no `state`, `localHash === state.sha256` e `remoteBlobSha !== state.gitBlobSha` (ou ausente no remoto).
  - `remote-deleted`: presente no `state`, `localHash === state.sha256` e ausente no remoto.
  - `conflict`: divergência real — editado localmente e alterado/removido remotamente, ou criado em ambos os dispositivos com conteúdo distinto (em bootstrap sem `state`, compara `gitBlobSha1(local)` vs `remoteBlobSha` para evitar falsos conflitos quando o arquivo já é idêntico).

### 5.9. `src/sync/conflict-path.ts`
- `buildConflictRemotePath(originalPath, existsFn)`: gera `<dir>/<nome>.conflict-remote.<ext>` (ou `<dir>/<nome>.conflict-remote` quando não há extensão). Se o arquivo já existir, adiciona sufixo incremental `-2`, `-3`, etc., preservando todas as versões anteriores.

### 5.10. `src/sync/engine.ts` e UI (`src/ui/*`, `src/main.ts`)
- `SyncEngine` recebe portas injetáveis (`VaultPort`, `GitHubPort`, `ConflictResolverPort`, `PlatformPort`) para ser integralmente testável sem Obsidian em execução.
- `src/ui/settings-tab.ts`: exibe campos `GitHub Owner`, `Repository Name`, `Branch` (padrão `main`), `Fine-grained PAT` (`type="password"`), toggle `Sincronizar pasta .obsidian/`, `Pastas/Padrões Excluídos` (separados por vírgula) e botão **Testar Conexão & Permissões** com diagnóstico claro de status, escrita e estado da branch.
- `src/ui/conflict-modal.ts`: modal interativo para arquivos de texto em conflito exibindo diff (`conflict-diff.ts`) e preview lado a lado com botões **Manter Local**, **Sobrescrever com Remoto** e **Salvar Ambos**. Fechar o modal ou pressionar `Esc` resolve automaticamente como **Salvar Ambos** (política conservadora sem perda de dados).
- `src/ui/status-modal.ts`: modal somente leitura exibindo o resultado de `getLocalStatus` (criados, modificados, removidos localmente e caminhos ignorados).
- `src/main.ts`:
  - Registra comandos na Command Palette:
    - `Manual GitHub Sync: Pull (Baixar alterações do GitHub)`
    - `Manual GitHub Sync: Push (Enviar alterações para o GitHub)`
    - `Manual GitHub Sync: Verificar Status / Diff Local`
  - Registra Ribbon Icons dedicados para **Pull** (`download-cloud`) e **Push** (`upload-cloud`), `StatusBarItem` e `SettingsTab`.
  - Mantém trava `isSyncing` (liberada em bloco `finally`) impedindo concorrência entre Pull/Push/Status.

---

## 6. Fluxos Detalhados de Execução

### 6.1. Pipeline de `PULL`
1. Verifica trava `isSyncing` e se `repoOwner`, `repoName`, `branch` e `githubToken` estão preenchidos.
2. Consulta `getBranchHead(config, branch)`:
   - Se `null` (repositório remoto vazio): exibe `Notice("Repositório remoto ainda está vazio. Execute um Push inicial para enviar o cofre.")` e encerra sem erros.
   - Se `head.commitSha === state.lastSyncedCommitSha`: exibe `Notice("Cofre já está atualizado com o GitHub.")` e encerra sem downloads extras.
3. Obtém o commit (`getCommit`) e a árvore recursiva (`getTreeRecursive`). Se `tree.truncated === true`, aborta com erro explícito antes de modificar qualquer arquivo local (proteção contra deleções indevidas).
4. Filtra caminhos remotos com `buildEffectiveExcludePatterns` e `findUnsafePaths`, varre os arquivos locais (`scanVaultFiles`) e executa `computeThreeWayDiff`.
5. Para entradas `remote-created` e `remote-modified`:
   - Baixa blobs via `getBlob` com concorrência limitada a `MAX_BLOB_CONCURRENCY` (4), garante criação das pastas pai e grava em disco via `writeBinary` (preservando notas Markdown e anexos binários como imagens/PDFs).
6. Para entradas `remote-deleted`:
   - Remove localmente apenas após confirmar que `localHash === state.sha256` (nunca apaga alterações locais não sincronizadas).
7. Para entradas `conflict`:
   - **Caso A — Modificado localmente e deletado no remoto:** mantém o arquivo local intacto, remove o registro antigo do estado (passando a constar como criado localmente no próximo Push) e adiciona aviso no resumo.
   - **Caso B — Arquivo binário em conflito:** mantém o arquivo local intacto e grava a versão remota em caminho gerado por `buildConflictRemotePath` (`<nome>.conflict-remote.<ext>`).
   - **Caso C — Arquivo de texto em conflito:** lê a versão local e a remota e abre `ConflictModal`:
     - `keep-local`: mantém o arquivo local.
     - `use-remote`: sobrescreve o arquivo local com o conteúdo remoto.
     - `save-both` (ou fechamento/Esc): mantém o arquivo local e grava a versão remota em `<nome>.conflict-remote.<ext>`.
8. Atualiza `sync-state.json` com o novo `lastSyncedCommitSha`, `lastSyncTimestamp` e metadados (`sha256`, `gitBlobSha`, `mtime`, `size`) apenas se todos os downloads obrigatórios tiverem sucesso.

### 6.2. Pipeline de `PUSH`
1. Verifica trava `isSyncing` e configurações obrigatórias.
2. Consulta `getBranchHead(config, branch)`:
   - **Trava Fast-Forward (obrigatória):** se `head !== null` e `head.commitSha !== state.lastSyncedCommitSha`, bloqueia imediatamente o Push e exibe:
     > `"Push bloqueado: existem alterações mais recentes no GitHub que ainda não foram baixadas. Execute o comando PULL antes de enviar."`
   - **Bootstrap de repositório vazio:** se `head === null` e `state.lastSyncedCommitSha === null`:
     - Varre o cofre (`computeLocalStatus`). Se não houver arquivos elegíveis, exibe `Notice("Nenhuma alteração local para enviar.")` e encerra.
     - Envia o primeiro arquivo via `createInitialFileViaContentsApi` (`PUT /contents/{path}`), obtendo `baseCommitSha` e `baseTreeSha`.
     - Se houver mais arquivos, empacota todos os restantes em um único commit complementar via Git Data API (`createBlob` -> `createTree` -> `createCommit` -> `updateBranchRef` com `force: false`).
3. Para repositório já inicializado:
   - Varre o cofre e executa `computeLocalStatus`. Se `created`, `modified` e `deleted` estiverem vazios, exibe `Notice("Nenhuma alteração local para enviar.")` e encerra.
   - Cria blobs (`createBlob`, concorrência máxima 4) para todos os arquivos `created` e `modified` em Base64.
   - Cria nova árvore (`createTree`) referenciando `base_tree` do commit atual, adicionando os novos blobs e marcando cada arquivo `deleted` com `sha: null`.
   - Cria 1 único commit (`createCommit`) com mensagem padronizada:
     `vault sync [mobile|desktop]: YYYY-MM-DD HH:mm`
   - Atualiza a referência da branch (`updateBranchRef` com `force: false`). Se o GitHub retornar `422` por condição de corrida remota, traduz para a mensagem de bloqueio Fast-Forward.
4. Grava o novo `sync-state.json` com `lastSyncedCommitSha`, `lastSyncTimestamp`, `gitBlobSha` retornado pelo GitHub e `sha256` local.

### 6.3. Pipeline de `STATUS` (Offline)
1. Verifica trava `isSyncing`.
2. Executa `scanVaultFiles` + `computeLocalStatus` sem nenhuma chamada de rede.
3. Abre `StatusModal` listando arquivos criados, modificados, removidos localmente e eventuais caminhos ignorados por segurança de nomes.

---

## 7. Estratégia de Testes, Build e Publicação

### 7.1. Suíte Automatizada (TDD com Vitest)
- Testes unitários dedicados para: `http.ts` (bloqueio de qualquer host diferente de `api.github.com`), `security.ts` (sanitização de token e exclusões hardcoded), `hash.ts` (SHA-256, Git blob SHA-1, Base64 em arquivos binários grandes), `state-store.ts` (ausência e JSON corrompido), `vault-scanner.ts` (cache `mtime`/`size` e `path-safety`), `diff.ts` (todos os 8 estados), `conflict-path.ts` e `github/api.ts` (tratamento de erros e retry).
- Suíte de integração em memória reproduzindo integralmente os **6 cenários da Matriz de Testes (Fase 5.4)**:
  1. Push inicial (Desktop) com notas Markdown e anexo binário (imagem PNG), validando commit único e integridade dos bytes.
  2. Pull limpo (Mobile) baixando todas as notas/binários e gerando `sync-state.json`.
  3. Trava de segurança pré-Push bloqueando envio quando o remoto está à frente.
  4. Resolução de conflito (mesma linha em texto nos 3 modos + preservação automática `.conflict-remote.<ext>` para binário).
  5. Exclusão segura (arquivo apagado no Mobile -> Push -> Pull no Desktop remove apenas se não houver alteração local pendente).
  6. Isolamento de credenciais (nem PAT, nem `data.json`, nem `sync-state.json` enviados mesmo com `includeConfigDir: true`; zero logs de token; zero watchers/intervals em `main.ts`).

### 7.2. Verificações de Qualidade e Empacotamento
- `npm run typecheck` (`tsc --noEmit`)
- `npm test` (`vitest run`)
- `npm run build` (`esbuild` production)
- `npm run audit:bundle` (valida ausência de módulos Node.js e URLs não autorizadas em `main.js`)
- `npm run package:dist` (gera `dist/manual-github-vault-sync/{main.js,manifest.json,styles.css}`)

### 7.3. Documentação e Publicação
- Criar `README.md` completo em português explicando geração do Fine-grained PAT (escopo mínimo), configuração no plugin, fluxo diário Pull/Push e instalação manual no Desktop, Android e iOS/iPadOS.
- Enviar histórico Git limpo para `https://github.com/LLuKe27/LLuKeServices_obsdian-Lsync.git` (`git push -u origin main`).
