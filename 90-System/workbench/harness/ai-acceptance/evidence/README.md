<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 合成离线验收证据

执行实现 SHA `7f07bbe738b50f78653c55125ea026285c453311`，实现与样本工作树为 clean；证据归档目录不计入实现工作树状态。该 SHA 从固定 `6b55bfe7ed7a3a352ebebf31a478291d53f6da45` 只新增本 harness。后续归档提交只保存本结果和日志，不改实现；本结果不冒称在归档 SHA 重跑。

[offline-result.json](offline-result.json) 记录 138 passed、0 failed、0 出站尝试、0 真实模型调用、0 费用，并按 [结果 Schema](../result.schema.json) 及额外计数/状态约束验证。实际 PDF/PPTX/DOCX parser 读取合成字节；OCR 正向使用测试 stub，分类正向使用手写 oracle。题源 proof 只绑定独立生成的合成页及精确片段 hash，不认证生产来源或净化真实笔记。圈画样本没有净化副本。

[verification.json](verification.json) 记录执行 SHA、源码指纹、检查命令、退出码及日志 hash。定向 ESLint、15 个 fixture / 16 个确定性字节检查均 exit 0。独立静态审查的任务 kind、工作树状态、题干原始页和结果状态码问题已补齐并通过定向检查；不是另一份独立运行结果。首轮 4 个本地 oracle 问题与修正记录在 verification.json，不合并累加各轮通过数量。

本环境未安装独立 Prettier 可执行文件，本批未运行 standalone 格式检查；未更改 package/lock，也未运行全仓库构建或回归。PDF 的 xref 固定宽度条目包含格式必需的尾空格，fixtures 内新增 .gitattributes 将文档/图片作为二进制，文本 diff 检查通过。

所有真实发送条件仍为 false。完整请求硬上界、账号 CNY/结算、共同预算 guard、协调器逐请求许可、可信 OCR 装配及 capture/账本签署绑定齐备前，不能依据本结果开启模型。合入协调器更新后的代码树时应重新运行此 harness 并保留新源码指纹；本证据不能自动沿用为不同源码的真实验收。
