# 2026-10-08 个人学习工作台上线记录

补记时间：2026-10-08 15:19（北京时间）；记录人：Codex2026-10-08-5。

## 上线结果

- 访问入口：[UNNC 学习工作台](https://unncstudy.online)，进入个人密码登录页；用户已在手机蜂窝网络确认可以打开。
- 独立应用项目：`/Users/provest/Desktop/UNNC-Workbench`。云端版本可以在 Mac 关闭后使用，第一阶段供本人使用，之后再考虑邀请同学。
- Notion 内容继续保留，方便移动端查看；任务完成仍以 Notion 作业表勾选为准。
- 用户已授权 Cloudflare 官方 Wrangler 管理发布、D1 和域名绑定，并上传 57 份课程资料（约 35.5 MB）及任务、回忆题状态。导入的云端快照包含 8 门课程、73 项任务、40 道回忆题和 15 个教学周；回忆题中 31 道使用中且到期。这些数量是本次导入结果。

## 域名、发布与访问保护

- Spaceship 域名 `unncstudy.online` 已使用 Cloudflare 名称服务器 `deborah.ns.cloudflare.com`、`leo.ns.cloudflare.com`，Cloudflare 域名已激活。
- Cloudflare Worker：`unncstudy-workbench`；D1 数据库：`unncstudy-personal`；已绑定个人域名，HTTPS 证书状态为 Active。
- 最后核对的部署版本：`caadd3da-957b-4a33-906a-072f33a1e9af`；发布日志确认自定义域名及数据库、资源绑定。
- 页面和课程资料均要求登录；云端保存密码摘要和会话签名密钥。已按用户要求修改个人密码并更新会话密钥，凭据保留在工作台私有配置中，本文不保存密码。
- 云端保存回忆练习原始回答和草稿；结束练习后等待正式批改。

## VPN 访问修复

- 现象：手机蜂窝网络可打开，而 Mac 开启 Clash Verge 的 VPN／TUN 后网站连接被重置。
- 检查发现默认代理线路访问该域名时 TLS 连接关闭；在 Clash Verge 全局扩展脚本中增加优先规则 `DOMAIN-SUFFIX,unncstudy.online,DIRECT`，通过应用编辑器保存并生效。
- 验证结果：规则模式与 TUN 保持开启时，登录页返回 HTTP 200，Safari 可以显示工作台登录页。其他网站继续沿用现有 VPN 规则。
- 保存位置：`/Users/provest/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev/profiles/Script.js`；原脚本备份：`/Users/provest/Desktop/UNNC-Workbench/.sites-runtime/vpn-fix/Script-original.js`。

## 当前边界与后续迭代

- 当前为个人账号版本；邀请同学前需要独立账号与每人数据隔离。
- 云端任务和资料来自导入快照；网页刷新只读取当前云端内容。新增本地资料或 Notion 变化需要重新导入／发布，尚未实现自动同步。
- 正式批改、错题与 Notion 学习状态同步仍由学习助手按项目流程处理。

## 核对依据

- [工作台说明](/Users/provest/Desktop/UNNC-Workbench/README.md)
- [实际部署日志](/Users/provest/Desktop/UNNC-Workbench/.sites-runtime/cloud/deploy.log)
- [HTTPS 证书状态截图](/Users/provest/Desktop/UNNC-Workbench/outputs/cloudflare-certificates-active.png)
- [VPN 开启时 Safari 访问结果](/Users/provest/Desktop/UNNC-Workbench/outputs/vpn-access-fixed.png)
