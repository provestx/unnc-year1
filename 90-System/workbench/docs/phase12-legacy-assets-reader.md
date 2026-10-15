<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Phase12：确切版本的旧上传文件只读 reader

`cloud/production-legacy-assets-reader.ts` 提供 `createProductionLegacyAssetsReader(options): LegacyAssetBytesPort`。它没有生产连接、默认 Fetcher、上传、资源创建、凭据、迁移、准入或部署功能。新测试仅用内存归档及 mock Fetcher，不访问真实文件。

服务端需独立供给：原版本 UUID、资源身份、原 Fetcher 对象、原命名空间 prefix、归档 ref 与独立 SHA256、不可变版本的 Fetcher/版本读取端口。`identity.handle` 必须为该 Fetcher 对象；构造时绑定原函数并复制冻结身份和配置。Fetcher 固定使用 `https://legacy-assets.invalid/<encoded physical key>`，其 hostname 由 ASSETS 忽略，不接受外部 origin。只发送 GET；不跟随重定向。非 200、Location、redirected、不同 response URL、编码、长度、字节 hash 不一致全部拒绝。SPA 回退即使 200 也必须通过原件 SHA256 核验，否则拒绝。

归档是无空白的 canonical JSON（对象 key 排序），形状为：

```ts
{
  format: "unnc-upload-inventory-sha256-v1",
  sourceResourceId: string,
  versionId: string,       // 独立固定的 UUID
  namespacePrefix: string,
  entries: [{ key: string, bytes: number, sha256: string }]
}
```

key 为解码后的物理路径，无前导 `/`、空段、`.`/`..`、百分号、query、fragment、反斜线、控制字符或无效 Unicode。非空 prefix 以 `/` 结尾，必须与资源 namespace 一致；空 prefix 明确表示整个上传且资源不能声明子 namespace。归档覆盖该原上传范围全部 key，包括从未被 D1 `fileAssets` 引用的 key。空库存允许，但必须由真实读取、独立 hash 相符的显式空归档供给，不存在默认空库存。

Wrangler **4.92.0** 的已安装 `wrangler-dist/cli.js` 中，`buildAssetManifest`（约 309276 行）构造 `path -> {hash,size}`，调用 `src/pages/hash.ts` 的 `hashFile`（约 238393 行）：**BLAKE3(base64(文件字节) + 最后扩展名去掉点号).hex.slice(0,32)**。这不是 SHA256。此 reader 故意拒绝原 manifest、`complete:true` 及自报完成字段；不会把 32 位上传 hash 扩写成 SHA256。

转换归档的可信供给者必须保留原完整上传 manifest、确切部署版本及来源证据，使用原完整上传字节，或使用独立绑定到该版本的 Fetcher 逐文件获取字节，验证原上传 hash 后计算 SHA256，并独立固定最终归档 hash/ref。不能从 D1 引用补出 inventory、用当前构建目录替代原上传、补漏靠索引或把任意 JSON 的 hash 当作完整性来源证明。此工程不实现归档转换器或生产版本注册表；完整来源链和 version-owned Fetcher **仍未供给**。模块只能验证被固定归档及字节的一致性，不能自行证明归档没有遗漏，也不能凭 `version()` 回调自行成为生产权威。

`list()` 每次实际读取归档、验证独立 archive SHA256，再逐文件 GET 并核验长度/SHA256，最后再次读归档与版本；返回所有实际核验 key，不筛掉未引用文件。`read(key)` 同样核验归档前后与版本，仅归档内存在的 key 才 GET；归档内缺 key 返回 null，非法/跨 namespace key 拒绝。`version()` 校验原归档与版本，返回独立固定 UUID。没有信任缓存。

显式 limits 限制 archive bytes、对象数、单对象/总字节、每次 IO timeout 与整个操作时间，并有硬上限。响应体逐块有界读取；超时 abort/cancel。可信 provider 必须遵守 AbortSignal，模块无法终止不响应取消的外部函数。并发调用各自受限；这里没有证明真实 Worker CPU、内存或请求配额足够。生产装配还须独立审核 native fence、资源别名、完整 inventory 来源、版本归属及容量，不自动接入生产。

定向命令：`node --test tests/phase12-legacy-assets-reader.mjs`。本批没有运行旧测试或更改 producer/core/aggregate/入口/SQL/CI。
