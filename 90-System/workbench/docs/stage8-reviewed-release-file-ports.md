<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 本地受控文件 read ports

本增量基于 `536242fc251467943c5cc25ac9e3d5d6a540a1f6`，把上一增量的抽象读取端口接到实际 Linux/Node 文件、干净 Git HEAD 与独立审批 catalog。只使用本地已有的受控产物，没有获取或读取 GitHub CI artifact ZIP，也不把 ZIP 元数据当作已读取模块字节。

## API 与独立审批来源

```js
const ports = await createReviewedReleaseFilePorts({
  approvalCatalog: { root: independentlyControlledDirectory, name: "catalog.json", sha256: serverReviewedCatalogByteSha256 },
  repositoryRoot,
  sourceRoot,
  artifactRoot,
  dependencyRoot,
  now, // 默认 Date.now
  signal, // 默认 30 秒期限；调用者可提供更早取消
});
const loader = createReviewedReleaseLoader({
  ...ports,
  uploadedVersionReader, // 必须由服务器另行提供；无默认 fetch/auth
});
const verifier = await loadReviewedReleaseVerifier(loader, scope);
```

返回 `approvalRoot`、`evidenceStore`、`buildInputReader`、`moduleReader` 及不可变 `fileSnapshot`。各端口 `read(query, { signal })` 接上原 loader；loader 再接原 opaque verifier。snapshot 是审阅信息，复制 JSON 不授予能力。

`approvalCatalog.sha256` 必须由独立可信服务器装配固定，不能来自请求、环境开关、标签或同一未验证 evidence 的自报摘要。catalog 根必须与候选仓库、源码、产物及依赖根完全分离，不能互为祖先；byte SHA 在解析前核对。组织上的独立审阅与目录写权限由可信装配负责，目录分离和 hash 不能自动证明人已审阅。生产 registry 与 CLI 仍关闭，没有安装生产目录或凭据。

## 固定文件与实际 snapshot

catalog 使用 `unnc-reviewed-local-files-v1`，严格包含上一增量的 `anchor`、`sourceFiles`、`configFile`、`lockFile`、`toolchainFiles`、`evidenceFile`、`buildRunFile`、`artifactManifest`。普通文件 row 为 `{ name, bytes, sha256 }`；工具链 row 另有 `kind`。catalog、evidence、build-run 文件必须由 `reviewedReleaseFileJsonBytes()` 生成 canonical JSON 加末尾换行，重复键和非 canonical 输入拒绝。源码/config/lock/package/native 读原始字节，不能用 JSON 摘要替代。

- `sourceRoot` 只允许等于受控 `repositoryRoot`，或其固定 `90-System/workbench`。只枚举固定 app 源码目录 `app/build/cloud/components/db/hooks/lib/scripts/types/tests` 与明确配置文件，不读取课程目录、data、公开学习资产或正文。源码包括 JS/TS/CSS/JSON/SQL 与固定配置；允许集合须完整匹配 catalog，遗漏、增加、重复及新 ignored 源码均拒绝。源码/模块字符范围沿用既有 loader；`@` 仅为受控依赖 scope 使用，不能让不支持的源码被静默忽略。
- config 只允许 `wrangler.json`、`wrangler.jsonc` 或 `vite.config.ts`；锁只允许 `package-lock.json`。evidence/build-run 固定为产物根的 `evidence.json` / `build-run.json`；模块完整集合位于 `modules/`，名称/类型/入口继续符合原 verifier schema。
- 依赖只读取明确列出的 package.json 和支持的 Linux esbuild/workerd native binary；包含 Wrangler 嵌套依赖位置。native 文件要求执行位、ELF 头和独立 catalog 固定的实际字节 SHA，流式重算，不执行它。工具链字节是 `unnc-installed-toolchain-files-v1` canonical JSON，包含实际 `process.version` 与实际包/native 文件信息；摘要必须等于独立 anchor。
- build-run 必须是可信构建运行器保留的真实 child 记录，固定在独立 catalog；严格要求 `npm run build`、exit0、signal/spawnError=null、未超时及有界开始/结束时间。文件适配器不自行构建，也不能从 JSON 自证 child 曾执行。测试实际执行临时小仓库的该命令并记录结果；生产构建来源仍须协调器审阅。

工厂第一次读取实际文件，捕获不可变 snapshot。每次读取重新核对独立 catalog、干净确切 HEAD、完整成员及实际字节，并绑定文件与根/中间目录的 dev/ino/mtime/ctime。相同 tuple 下改写、替换后恢复相同 hash、目录替换、过期或撤销均拒绝。Git 在快照前后检查，`status` 后再次检查 HEAD。

## 路径、取消和 Git 边界

要求真实 canonical 绝对根，拒绝根及路径中的 symlink、遍历、硬链接和非普通文件。Linux `/proc/self/fd` 对已打开目录逐段使用 `O_NOFOLLOW`，防止父路径替换把读取导向其他目录；最终叶文件用 `O_NONBLOCK` 打开后先检查 regular 类型，FIFO 不占等待线程。读取前后核对 fd、当前路径和捕获身份。源码单项最多 64 MiB、总计 128 MiB/4096 项；配置与 JSON 记录另有较小上限，native 流式 SHA 最多单项 512 MiB。只在明确白名单内读取内容，禁止 `.env`、credentials、keys、secrets、`.aws`、`.codex`、`.ssh`、`.git`、真实学习资料及持久学习状态目录。

只执行固定 `/usr/bin/git` 的 `rev-parse`/`status`，固定 cwd/worktree、关闭 fsmonitor/hooks/external diff 与 global/system 配置，并固定 excludes/attributes 文件为 `/dev/null`。不运行 remote/fetch/config，不用文件 API 直接读取或打印 `.git/config`。Git 进程正常读取其仓库 metadata；这些 metadata 必须来自受控构建仓库，本适配器没有把 Git 变成进程文件沙箱，也没有检查或重试被平台阻断的权限审计。错误统一关闭，不暴露 stderr、路径、字节或取消原因。

所有读取有取消检查，迟到返回不继续启动后续读取。路径检查及 native SHA 不改变目录权限。测试的 catalog 是明确合成审批根，package/native 样本为合成字节；只有临时文件读取、Git 与小构建 child 是实际执行，不能称生产依赖、账号或上传验收。

## 根协调器接入判据

准备受控、不可变且已审阅的源码/构建目录；使用实际完整 allowlist、最终配置、锁、已安装工具链及真实 child 记录生成 evidence。由独立审阅来源固定 catalog byte SHA 与上传后确切 approval anchor。再提供经审阅的 exact uploaded-version Response 端口，连接既有维护/备份/资源资产验证与 stage-only 编排。当前剩余生产接缝是实际审批 catalog 的创建与审阅、构建产物装配、真实版本读取及发布安全门槛，仍不是“配 key 即可”。

## 干净源码验收

正式源码为 `9fa696dee8c4f7bae6f91a88c1acfb31dc1fba32`。2026-10-13 13:06:11–13:06:35 UTC，新文件端口完整 **22/22**，连同 loader、原证明及原发布编排四个完整文件共 **117/117**；fail/cancel/skip/todo 均0。变更文件 lint、format 两个独立 child 也通过。三个 child 均 exit0、signal/spawnError=null、未超时；前后干净 HEAD、相关源码/配置/锁、已安装依赖标识及实际 Node 二进制 hash 稳定。

[完整 evidence 索引](evidence/stage8-reviewed-release-file-ports/index.json)包含原始 stdout/stderr、实际 child 记录、前后 hash 清单与执行器。测试原日志 SHA256 为 `b07545fca1471ee9981dea54bb12efab780cf76b41c77f6b01ea97f9e1f46776`。预提交 npm 配置错误、scope 路径错误、单例诊断和支持运行独立保存，不替代干净源码验收。未扩大任何读取/测试上界、删除断言或 skip。原日志保留原始字节；说明与 evidence 的后续提交不修改运行源码。
