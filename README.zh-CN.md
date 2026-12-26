# Lark 销售问答助手

**用在飞书 / Lark 群里的 AI 客服机器人：宁可不答，也不答错。**

常规问题由 Claude 根据你自己的知识库回答。退款、赔偿、争议、风控一律转给人工。
这条规则写在代码里，AI 绕不过去。

[English](README.md)

![终端演示：密码问题直接回答，赔偿要求转人工复核，没有资料的问题转给团队](docs/demo.gif)

## 一分钟试用

不需要飞书应用，也不需要 API key。演示用的都是虚构资料。

```bash
git clone https://github.com/jacklee81899/lark-sales-assistant.git
cd lark-sales-assistant
npm install
npm run demo
```

离线演示用的是真实的安全规则和关键词搜索，没有调用 AI。想看 Claude 理解口语问题并写回复，
在 `.env` 填入 `ANTHROPIC_API_KEY`，再运行 `npm run demo -- --ai`。

## 每个问题会怎样处理

| 问题类型 | 机器人的做法 |
|---|---|
| 知识库里有明确答案 | 在话题里回复结论，附上可直接转给客户的话术 |
| 涉及资金、赔偿、争议或风控 | 在日志里写好草稿，不作任何承诺，转给人工 |
| 关于某个客户的账户 | 先要账号，再转给人工 |
| 问题不清楚 | 反问一个简短的问题 |
| 没有可靠答案 | 直接说明并转给人工 |
| 打招呼、道谢 | 不回复 |

## 为什么比较稳妥

- **AI 前后各检查一次。** [`src/router.ts`](src/router.ts) 的关键词先判断；写好的回答如果听起来像承诺，也会被拦下。
- **只用你的资料回答。** 提示词禁止使用外部知识，找不到对应条目就不回答。
- **品牌之间互不混淆。** 每个群可以对应一个平台，不会出现其他平台的文章。
- **自动学习的答案会标明。** 从同事回复中学到的内容会提醒"尚未审核"，在话题里回复 `#wrong` 就能删除。

没有完美的过滤。请按自己的业务修改关键词，并先在测试群试用。

## 接入飞书 / Lark

需要 Node.js 20+、一个自建应用和 Claude API key。不用服务器，也不用公网地址，一台不关机的电脑就能运行。

1. 在[飞书开放平台](https://open.feishu.cn/app)（国际版：[Lark](https://open.larksuite.com/app)）创建自建应用，开启**机器人**。
2. 添加权限：`im:message`、`im:message.group_msg`、`im:resource`、`im:chat:readonly`。同步知识库还要 `wiki:wiki:readonly` 和 `docx:document:readonly`。
3. 在**事件与回调**选择**长连接**，订阅 `im.message.receive_v1`。
4. 发布版本，请管理员审批。
5. 运行 `cp .env.example .env`，填写三个必填项。飞书用户把 `LARK_DOMAIN` 改成 `feishu`。
6. 把机器人加进测试群，运行 `npm run list-chats`，把群 ID 填到 `ALLOWED_CHAT_IDS`。
7. 把客服的 open_id 填到 `HANDOVER_OPEN_IDS`。不填的话，转人工时没有人会收到通知。
8. 运行 `npm start`。

Windows 用户可以直接双击带编号的 `.bat` 文件。

知识库格式、隐私说明和代码结构请看[英文版](README.md#give-it-knowledge)。

## 参与

欢迎提 issue 和 PR，尤其是其他行业的关键词。如果对你的团队有帮助，点个 ⭐ 可以让更多人找到它。
