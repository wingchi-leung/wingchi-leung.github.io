---
title: "构建长任务Agent（一）：SSE没你想得那么简单"
date: "2026-10-16"
tags: ["AI", "Google"]
---
## 前言

开发过 Agent 的人应该都有过这样的经历：

一开始只是想做个简单的聊天框，让 LLM 调用工具，再把结果返回给用户。可随着产品不断迭代，问题逐渐出现：

- Agent 正在输出，用户刷新页面，消息突然没了。
- 网络中断后重新连接，前面的内容无法恢复。
- 用户明明只发了一条消息，结果出现两条回答。
- Agent 还在执行，但前端已经显示任务结束。


原本几十行就能完成的 Agent Loop，最后变成了一堆流式通信、消息状态和异常处理代码。

这里不仅有 AI 的上下文工程问题，还有大量传统软件工程问题。

本系列想结合 Python + React，整理长任务 Agent 开发过程中容易遇到的工程问题。本篇是第一篇：SSE 
## 从Agent Loop说起

首先，一开始都很美好，构建一个LLM API，一个简单的ReAct Loop

```python
async def agent_loop(messages, tools, max_steps=20):
    for _ in range(max_steps):
        response = await llm.chat(
            messages=messages,
            tools=tools
        )
        messages.append(response.message)
        if not response.tool_calls:
            return response.content
        for call in response.tool_calls:
            result = await execute_tool(
                call.name,
                call.arguments
            )
            messages.append({
                "role": "tool",
                "tool_call_id": call.id,
                "content": str(result)
            })
```

代码很简洁，LLM 负责决策，工具负责执行，循环直到模型不再调用工具。

但随着产品不断迭代，事情开始变得复杂。

**第一阶段：需要流式输出。**

用户不可能一直盯着空白聊天框，于是我们引入 SSE，把 LLM 的 Token 实时推送给前端。原本简单的 `return` 变成了 `yield`，还要处理工具调用事件、连接断开和异常。

**第二阶段：需要持久化和多轮对话。**

用户刷新页面，聊天记录不能丢。于是接入数据库，保存消息、工具调用结果和会话状态。

但新的问题出现了：前端已经乐观展示了消息，后端又通过 SSE 推送一次，同一条消息出现两遍。更糟糕的是，消息显示成功，却没有真正写入数据库。

**第三阶段：Agent 开始执行长任务。**

原本几秒钟的对话，变成需要几分钟的搜索、分析和工具调用。

HTTP 请求可能超时，SSE 可能断开，用户刷新页面后任务是否还在运行？如果在第 8 次工具调用时失败，应该从头执行还是继续执行？

**第四阶段：用户需要控制 Agent。**

用户希望随时停止生成、修改任务方向，甚至在 Agent 运行过程中发送新消息。

这时候，简单的 `asyncio.Task.cancel()` 已经不足以解决所有问题。取消的是请求、任务，还是正在执行的外部工具？已经产生的副作用又该怎么办？

**第五阶段：开始修补各种边界情况。**

于是代码里逐渐出现：

- `is_running`、`is_streaming`、`is_cancelled` 等多个状态变量。
- 前端 Zustand、聊天 UI 组件、后端数据库各自维护一套消息状态。
- SSE 断线重连、轮询兜底、任务恢复逻辑相互交织。
- 各种 `try/except`、超时处理和重试逻辑散落在不同函数里。
- 不同的Agent系统有自己不同的业务需求

最终，一个几十行的 Agent Loop，演变成了上千行充满隐式状态和边界条件的系统，还夹杂着独特的业务代码。工程问题之上，还要考虑上下文工程

![[Pasted image 20261117155959.png]]

构建一个Agent系统我们得考虑：

- LLM请求都是无状态的，但agent需要有状态: 他需要记得自己在做什么，需要完成什么目标
- 每一轮让Agent的输入输出都需要考虑实时展示和持久化 
- LLM的不确定性要求系统是容错，可重试 
- LLM的成本不允许系统每次重来，断点需要恢复 
- 如何选择合适上下文使LLM能够有足够且精准的信息完成任务
- 如何构建工具使LLM选择正确的工具完成任务
- 如何让系统可观测，失败的任务能够分析和调优（包括成本调优）

🤷‍♀️让我们一步步来吧

先看SSE： 让模型的回复实时可见。
## SSE

SSE（Server-Sent Events）是基于 HTTP 的服务端单向推送机制，属于HTML5的标准之一，它允许服务端不断发送数据到客户端，而不需要客户端持续发起请求。

客户端发起 HTTP 请求，服务端返回 `Content-Type: text/event-stream`来标记返回的数据流，并保持响应持续输出。当数据到达客户端时，浏览器会自动触发 `message` 事件来处理。 

SSE数据以纯文本格式传输，每条消息由若干字段组成，字段之间用换行符`\n` 分割, 每个消息以两个换行符(`\n\n`)结尾 

`event` 表示事件类型，`data` 是数据内容 ，客户端可以根据event的类型进行不同处理，比如显示不同内容或者触发特定的交互结果

```python
 event:事件类型
 data: 数据内容 
 id : 消息id （可选）
 retry： 重连时间（可选） 指定重连等待时间，单位为毫秒
```

一个简单的例子：
``` python
from fastapi import FastAPI 
from fastapi.responses import StreamingResponse 
import time 
import asyncio

app = FastAPI() 

def generate_stream(): 
	for i in range(1, 11): 
		yield f"data: Message {i}\n\n" 
		await asyncio.sleep(1)         
		
@app.get("/stream") 
async def stream(): 
	return StreamingResponse(generate_stream(), media_type="text/event-stream")
```
*这个例子我们使用 `generate_stream` 生成数据流，使用`yield`逐步发送消息内容，其中 `streamingResponse` 类用于将数据流作为响应发送给客户端，并指定`media type` 来标识这是一个SSE流。

### 协议基础

SSE 的 MIME 类型是 `text/event-stream`，编码固定为 UTF-8， 协议定义了一个事件流由若干 `event` 组成，每个 `event` 由若干 `field` 或 `comment` 行构成，以一个`\n\n`空行结束。

所以流的结束不代表事件的结束，如果服务器在发送最后一行data后直接关闭连接，没有补上空行，浏览器不会派发这个事件，而是会被丢弃。


SSE 只有5个有意义的行类型，`event`、`data`、`id`、`retry`，以及以 `:` 开头的注释行。字段名必须逐字匹配，不做大小写兼容。写 `Data:` 不会生效。

``` python
event: message ← 事件类型（可选，默认 message）
id: 12345 ← 事件 ID（可选，用于断线重连） 
data: 消息内容 ← 数据内容（必填） 
data: 第二行 ← 可以多行 data \n\n ← 结束标志
retry: 指定重连等待时间，单位为毫秒 
```

### 浏览器接收SSE 

浏览器原生提供了EventSource作为实现SSE的API， 属于HTML5标准的一部分，其设计目标是消费`text/event-stream` 格式的数据流 ,除了IE之外，现代浏览器都会支持。

**EventSource 的状态机** 
	EventSource原生的只有三个连接状态，Connecting，Open，Closed 
```javascript
const source = new EventSource("/stream");

// 接收默认 message 事件
source.onmessage = (event) => {
  console.log(event.data);
};

// 连接异常
source.onerror = (error) => {
  console.error("SSE error", error);
};

// 主动关闭连接
// source.close();
```

`EventSource` 会向服务端发起 GET 请求，接收到符合 SSE 格式的完整事件后，触发对应的事件回调。

需要注意，如果服务端发送了自定义事件类型，那么客户端需要通过 `addEventListener` 监听指定事件，例如：

```text
event: token
data: {"text":"你好"}

event: tool_start
data: {"name":"web_search"}

event: tool_result
data: {"result":"搜索完成"}

event: done
data: {"status":"completed"}
```
这里开始出现一个变化：**我们传输的不再只是文本，而是 Agent 的执行事件。**

Token 需要追加到消息中，工具调用需要展示执行状态，任务结束需要通知前端更新 UI。不过，这些还只是最简单的情况。


EventSource也有一些局限性： 
- 仅支持GET方法，无法发送POST/PUT/DELETE请求，无法携带请求体
- 无法设置 `Authorization`、`Content-Type` 等自定义请求头（除非通过 URL 参数传递 token，但不安全）
- 无法发送JSON Body
- 错误处理有限，无法获取http状态码等详细信息

 POST 接口在 SSE 场景非常常见：

- **AI 对话接口**：需要将用户的 prompt 作为 JSON body 发送，服务端流式返回生成内容
- **复杂查询**：筛选条件太多，URL 参数放不下或不够安全
- **需要鉴权**：请求头中需要携带 `Authorization: Bearer xxx`
- **批量操作进度**：需要发送操作 ID 或参数，服务端推送进度


所以很多 Chat SDK 选择 `fetch` + `ReadableStream`，而不是原生 EventSource。（因为EventSource只能发送get请求）

> ReadableStream 是 浏览器 Streams API的核心接口，代表一个可以组块读取的数据流，在SSE语境里，它最重要的身份是： `fetch()` 返回的Response.body就是一个ReadableStream,让浏览器能手动消费服务器的字节，而不依赖EventSource 


如下是一个拿到读取器并循环读块的代码
``` javascript 
const response = await fetch('/api/stream', { method: 'POST', body: ... });
const reader = response.body.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  const text = decoder.decode(value, { stream: true });
  // 自己按 SSE 格式解析 text（空行分事件、data 拼接等）
}
```

**代价是：** 放弃了EventSource的自动重连和 Last-Event-ID管理，断线后需要自己实现退避重连，并需要自己维护  Last-Event-ID 并在重连请求头带上，换来POST，自定义鉴权头等完整控制权。

还有另一个方案：将发送消息和接收事情拆分成两个请求：

``` python
POST /run
    |
	|__ 创建Agent 任务
			|
			|
Get /run/{run_id}/events 
	|
	|__ EventSource 订阅执行事件
```

		这样可以保留通过POST发送复杂消息，又能用EventSource来接收事情 

### 断线和重连

前面我们已经通过 SSE 实现了流式输出。但实际使用中，网络并不总是稳定的。
假设 Agent 正在执行任务，已经输出了 500 个 Token，突然网络断开了。此时可能会有一些问题：
- 浏览器会不会自动重新连接？
- 断开期间产生的消息会不会丢失？
- 重新连接后，如何知道应该从哪里继续接收？

原生 `EventSource` 默认支持断线重连。

在连接断开时，会触发`EventSource`的`error`事件，同时自动重连，在连接成功时，`EventSource` 会把`Last-Event-ID` 属性作为请求头发送给服务器，（客户端在每次接受消息时，会把消息的id字段作为内部属性 `Last-Event-ID` 存储起来。 ）这样服务器就可以根据这个`Last-Event-ID`做出相应的处理 

但问题来了：**重新连接并不意味着恢复之前的消息。**

如果服务端每次收到请求都重新调用一次 LLM，那么网络断开后重新连接，可能导致整个 Agent 从头执行。显然，这不是我们希望的结果。这里就需要用上 `Last-Event-ID`
 
前面会提到，浏览器会记录最后接收到并完成事件派发的 ID。

``` text

id: 102
event: token
data: {"text":"，我正在"}

id: 103
event: token
data: {"text":"分析问题"}
```

假设客户端收到事件 `102` 后断开连接，那么原来的 `EventSource` 自动重连时，会在 HTTP 请求头中携带：

```http
GET /runs/123/events
Last-Event-ID: 102
```

服务端就可以根据这个 ID，返回尚未接收的后续事件。

但这里有一个容易忽略的地方：

==SSE 协议只负责传递最后一个事件 ID，并不会自动帮我们保存和恢复消息。==

如果服务端没有保存事件 `103`、`104`，即使知道客户端最后收到了 `102`，也没有办法恢复缺失的数据。因此，要真正支持断点续传，需要服务端具备事件存储与重放能力。

例如，我们可以将 Agent 的事件保存到数据

| run_id | seq | event      | data       |
| ------ | --- | ---------- | ---------- |
| 123    | 101 | token      | 你好         |
| 123    | 102 | token      | ，我正在       |
| 123    | 103 | token      | 分析问题       |
| 123    | 104 | tool_start | web_search |
客户端重连时，服务端根据 `Last-Event-ID` 查询后续事件：

```sql
SELECT *
FROM run_events
WHERE run_id = '123'
  AND seq > 102
ORDER BY seq ASC;
```
通过查询后先补发缺失的事件，再继续订阅实时产生的新事件。实现时还需要保证补发和实时订阅之间不会漏掉事件，网络中断就不必导致聊天内容丢失。

不过，这只是解决了同一个 EventSource 对象的自动重连。

如果用户刷新页面，原来的 EventSource 对象就不存在了，浏览器也不会自动为新对象恢复之前的事件 ID。我们还需要从服务端获取历史状态，或者由客户端重新提交保存的游标。

#### 刷新页面后的恢复

刷新后的恢复有几种方案，我们从基础到复杂介绍一遍：

**方案一:全部重放**

最直接的方案是，将事件保存在服务器，每次刷新后从头读取。

用户刷新页面后，前端重新创建连接，明确要求从头获取：


```javascript
const source = new EventSource(
  "/runs/123/events?after=0"
);
```

服务器先重放已经保存到事件，然后再继续推送新产生的事件，前端根据事件重新构建消息，工具调用和执行状态。这里要保证事件日志包含重建页面的所有信息，并且在历史重放和继续推送之间不会有事件遗漏。

这种方案的优点是实现思路简单，不需要额外设计消息快照。

但是缺点也很明显：假设agent已经产生了上千个事件，每次刷新都要全部重传并处理事件，对于较长任务来说，网络开销和前端重建成本都会增加。

使用场景：简单 ChatBot、短任务、事件量较少的应用。 

**方案二：历史快照+增量事件**

为了避免每次都从头重放，我们可以引入历史快照。核心思路是 ： **历史快照负责恢复已经形成的UI状态，SSE只补充快照之后产生的新事件**

例如，用户刷新页面时，先查询 

``` javascript
GET /runs/123
```

```json
{
  "run_id": "123",
  "status": "running",
  "messages": [
    {
      "id": "m1",
      "role": "assistant",
      "content": "你好，我正在分析"
    }
  ],
  "last_event_id": 103
}
```

`last_event_id: 103` 表示这份快照已经包含截至事件 103 的更新。

前端就可以先展示历史消息，再从事件103之后继续订阅

```javascript
async function restoreRun(runId) {
  const res = await fetch(`/runs/${runId}`);
  if (!res.ok) throw new Error("Restore failed");

  const snapshot = await res.json();

  // 1. 恢复历史状态
  setMessages(snapshot.messages);

  if (snapshot.status !== "running") return;

  let cursor = snapshot.last_event_id;

  // 2. 只获取新的事件
  const source = new EventSource(
    `/runs/${runId}/events?after=${cursor}`
  );

  source.addEventListener("token", (event) => {
    const seq = Number(event.lastEventId);

    // 3. 去重
    if (seq <= cursor) return;

    appendToken(JSON.parse(event.data));
    cursor = seq;
  });

  return source;
}
```
这个方案需要注意两个问题： 一、快照和游标必须一致，否则会丢失事件。 二、快照查询和SSE订阅之间不能出现事件空档。比如查询快照时事件已经到了103，建立连接时Agent又产生了104、105. 服务器应该先补发游标之后的事件，再持续推送新增事件，并保证两个阶段不会漏事件。

同时，前端也应该使用事件id，消息id和工具调用id处理重复数据，避免同一条消息被渲染两次。

相比第一种方案，这种方式更适合多轮聊天和长任务。但他也引入了更多状态：历史消息，任务状态，事件日志和前端UI必须保持一致。

**方案三：持久化Run + 可恢复事件流**：

再往前走一步，我们会发现，SSE恢复只是长任务Agent可靠性的一部分。 假设用户关闭浏览器后，Agent还要运行5分钟，这时候仅仅恢复消息是不够的，还要保证任务不会因为HTTP连接断开而停止。

成熟的Agent系统通常会把任务执行，状态存储和事件传输分开处理：

``` text
	 Client
	    |
	    | POST /runs
	    ↓
	API Server 
		|
		| 创建Run
		↓
	Durable Worker
		|
		|-- LLM / Tools 
		|-- Checkpoint
		|-- Event Log
				|
				|
		Event Reader -> SSE -> Client 
```

系统会分成三个部分：

**1、 Run：管理Agent的执行生命周期** 

客户端发起  `POST /runs`  服务器创建一个具有唯一run_id的任务，并交给后台的woker执行，即使客户端关闭页面，Agent也可以继续运行。

**2、Event Log：保存可恢复的执行事件**

Agent每产生一个事件，就通过事件系统进行持久化或可恢复的缓冲

```json
{
  "run_id": "123",
  "seq": 104,
  "type": "tool_start",
  "message_id": "m1",
  "data": {
    "tool_call_id": "t1",
    "name": "web_search"
  }
}
```

事件不再直接依赖某个SSE连接，而是先进入事件日志，再由SSE订阅者读取。

于是，客户端可以随时断开，重新订阅。实际上，如果每个Token生成时都要独立写入数据库，消耗性能会过大，实际系统可以批量保存Token，采用Redis Streams等事件存储，并定时生成消息快照，在性能和恢复精度之间权衡。

**3、Checkpoint：恢复Agent的执行，而不仅是界面**

Event Log解决的是客户端如何恢复执行过程的展示，但如果后台Worker自己崩溃了呢？

这时还需要 Checkpoint（检查点），保存 Agent 的执行状态，例如当前步骤、上下文、已完成的工具结果等。Worker恢复后，可以根据检查点继续执行尚未完成的工作，而不是每次从第一步重新调用LLM。

这里也不能简单理解为从程序中断哪一行恢复运行，恢复通常需要处理工具调用的幂等性，防止重试时产生外部副作用。

这样，我们就建立了两种独立恢复的能力：

- 事件恢复：客户端断线后，重新获取缺失的UI事件。
- 任务恢复：Worker失败后，从持久化的执行状态继续工作。

**市面上的实现**

上面提到的几种方式，在一些主流的Agent框架和API可以看到。 

Vercel AI SDK 提供了 resumable streams的实现，可以通过持久化流数据，在页面刷新后重新连接，其官方方案使用的 resumable streams，Redis和数据库中活动流的关联信息，也说明了一个限制： 启用流恢复后，不能简单地用客户端`stop()`取消生成，需要单独设计停止接口。 

**LangGraph** 通过 Checkpointer 保存 Graph State，支持中断、状态恢复和持久化执行。它主要解决 Agent 执行状态的问题， 没有提供完整的前端 SSE 事件日志。

**OpenAI Responses API** 的 Background Mode 则展示了另一种方式：让长时间运行的模型请求在后台执行，并根据响应 ID 查询状态；对于支持流式恢复的请求，还可以通过事件序号继续读取。

**AG-UI** 则尝试标准化 Agent 与前端之间的事件，例如运行开始、文本增量、工具调用和状态更新。但事件协议本身并不能替代持久化、任务调度和故障恢复。

我们不一定一开始就需要 Redis Streams、消息队列和复杂的 Worker 系统。

但如果产品要支持页面刷新、长任务、用户主动取消以及执行失败后的恢复，最终就必须明确区分三件事：**Agent 正在执行什么、已经保存了什么，以及客户端正在看到什么。**

 
## SSE 的工程实践

前面我们了解了 SSE 的协议、接收方式和断线恢复方案。但要真正将 SSE 用到 Agent 系统中，还有一些工程问题需要处理。

例如，LLM 长时间没有输出，连接会不会超时？用户关闭页面后，服务端是否还在执行？为什么在本地正常流式输出，部署之后却变成一次性返回？

先从 Python 的 SSE 实现说起。 

在 FastAPI 中，最直接的方式是使用 `StreamingResponse`。

``` python 
import asyncio
import json

from fastapi import FastAPI
from fastapi.responses import StreamingResponse

app = FastAPI()

async def generate():
    for i in range(5):
        data = json.dumps({"text": f"Token {i}"})
        yield f"event: token\ndata: {data}\n\n"
        await asyncio.sleep(1)

@app.get("/stream")
async def stream():
    return StreamingResponse(
        generate(),
        media_type="text/event-stream"
    )
```

`StreamingResponse` 本质上是一个通用的 HTTP 流式响应工具，并不专门针对 SSE。

我们需要自己拼接 `event`、`data`、`id` 等字段，保证事件以空行结束，同时考虑心跳、连接断开等问题。

对于简单的 Demo，这已经足够了。但如果每个 Agent 项目都要重复实现这些细节，就没有太大必要。

因此，Python 社区提供了 `sse-starlette`，专门处理 SSE 协议和连接管理。

其实从 FastAPI 0.135.0 开始，FastAPI 也提供了原生的 `EventSourceResponse`，能够直接生成 SSE 事件，并内置一些常见处理机制。

使用新版 FastAPI 可以这样写：

``` python 
import asyncio

from fastapi import FastAPI
from fastapi.sse import EventSourceResponse, ServerSentEvent

app = FastAPI()

@app.get("/stream", response_class=EventSourceResponse)
async def stream():
    for i in range(5):
        yield ServerSentEvent(
            event="token",
            id=str(i + 1),
            data={"text": f"Token {i}"}
        )
        await asyncio.sleep(1)

    yield ServerSentEvent(
        event="done",
        data={"status": "completed"}
    )
```

现在我们不需要手动处理 SSE 的文本格式了，框架负责把事件编码成符合协议的响应。

如果项目已经使用较新的 FastAPI，原生支持通常就能满足基础需求。

对于需要更细粒度控制的场景，`sse-starlette` 仍然是一个成熟的选择。它提供了可配置的心跳、发送超时、连接检测，以及服务端关闭时的清理机制。

下面我们以 `sse-starlette` 为例，看看这些参数解决了什么问题。

### 连接管理：心跳、超时与取消

``` python 
import asyncio
import logging

from fastapi import FastAPI, Request
from sse_starlette import EventSourceResponse, JSONServerSentEvent

app = FastAPI()
logger = logging.getLogger(__name__)

@app.get("/agent/stream")
async def agent_stream(request: Request):

    async def generate():
        try:
            for i in range(10):
                if await request.is_disconnected():
                    return

                yield JSONServerSentEvent(
                    event="token",
                    id=str(i + 1),
                    data={"text": f"Token {i}"}
                )

                await asyncio.sleep(1)

            yield JSONServerSentEvent(
                event="done",
                data={"status": "completed"}
            )

        except asyncio.CancelledError:
            logger.info("SSE stream cancelled")
            raise

        finally:
            logger.info("SSE stream cleanup")

    return EventSourceResponse(
        generate(),
        ping=15,
        send_timeout=30,
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no"
        }
    )
```

相比最开始的 `StreamingResponse`，这里有几个值得注意的地方。

**1. 心跳（ping）**

``` text 
ping=15
```

表示每隔 15 秒发送一次心跳。

Agent 不总是在输出 Token。例如，调用搜索工具、执行代码或等待外部 API 响应时，可能几十秒都没有新事件。

如果连接长期没有数据，一些代理服务器可能认为连接已经空闲，并主动断开。

`sse-starlette` 可以独立于业务事件发送心跳，减少这种情况的发生。

**2. 发送超时（send_timeout）**

```
send_timeout=30
```

这里需要区分两个容易混淆的概念。

LLM 生成超时，是模型迟迟没有返回结果。

SSE 发送超时，是服务端尝试向客户端写入数据，但发送操作长时间无法完成。

例如，客户端网络极慢，或者连接处于异常状态，服务端可能一直阻塞在发送操作上。

`send_timeout` 用来限制单次发送操作的等待时间，避免异常连接长期占用服务端资源。

它不是整个 Agent 任务的超时时间，也不负责限制模型调用时间。

**3. 断连检测与取消**

```
if await request.is_disconnected():
    return
```

这行代码用于主动检查客户端是否已经断开连接。

此外，`EventSourceResponse` 自身也会监听连接断开。当连接结束时，正在运行的响应任务可能被取消。

Python 的异步取消通常通过 `asyncio.CancelledError` 传播：

```
except asyncio.CancelledError:
    logger.info("Stream cancelled")
    raise
```

这里不要直接吞掉取消异常，否则可能干扰正常的任务清理和连接关闭。

不过，还需要注意一点：取消并不意味着代码会立刻停止执行。

Python 的异步取消是协作式的，通常要等到协程运行至可取消的 `await` 位置才会生效。如果内部执行了阻塞操作，取消就可能无法及时响应。

这也是为什么 Agent 工具调用最好使用支持异步与超时控制的接口。

### 为什么部署之后 SSE 不流式了？

还有一个很常见的现象。

本地开发时，LLM 的 Token 一个一个返回，前端也能实时显示。

但部署到服务器之后，用户等了十几秒，所有内容突然一次性出现。

这不一定是 Python 代码的问题，而可能是中间的代理服务器在缓冲响应。

例如：

``` python 
LLM
 │
 ▼
FastAPI
 │   Token 1
 │   Token 2
 │   Token 3
 ▼
Nginx（缓冲）
 │
 │   等待缓冲区积累数据
 │
 ▼
Browser
     一次收到多个 Token
```

反向代理可能为了提高普通 HTTP 响应的传输效率，先缓存部分数据，再一次性发送。

但 SSE 需要服务端持续、及时地推送数据，这种行为就会破坏流式体验。

对于 Nginx，可以在对应的接口配置中关闭响应缓冲：

``` config 
location /agent/stream {
    proxy_pass http://127.0.0.1:8000;

    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_cache off;

    proxy_read_timeout 300s;
}
```

也可以通过响应头提示 Nginx 不要对该响应进行缓冲：

```
X-Accel-Buffering: no
Cache-Control: no-cache
Content-Type: text/event-stream
```

需要注意，这些设置不能保证所有代理、CDN 或云平台都会按照预期传输数据。

如果部署后 SSE 没有正常流式输出，可以先使用：

```
curl -N http://localhost:8000/agent/stream
```

观察服务端是否逐步返回事件，再对比经过反向代理之后的效果。

如果本地正常、经过代理后不正常，就需要检查缓冲、压缩、中间件以及网关配置。

另一个常见问题是超时。

`proxy_read_timeout` 控制的是代理等待上游继续发送数据的超时时间，并不等于允许请求无限运行。

即使配置了心跳，云平台仍然可能设置单次 HTTP 请求的最长执行时间。因此不能把心跳理解为长任务的完整解决方案。

### 事件与持久化状态不一致

在做Agent的实际开发中，仍然可能出现另外一类的问题：
- SSE 已经显示任务完成，但数据库中没有对应消息。
- 工具调用已经结束，刷新页面后却依然显示 Running。
- 前端展示了完整回答，重新加载历史记录后消息突然消失。

根本原因在于：**SSE 事件、数据库消息和 Agent Run 状态可能通过不同的代码路径更新，并不具有原子性。**

例如：

```text
Agent 生成结果
      |
      +--> SSE: DONE 发送成功
      |
      +--> DB: 消息写入失败
```

用户在当前页面看到了完整答案，但刷新后数据库没有记录。

所以，工程上需要明确一个原则：**事件应该反映已经可靠提交的状态，而不是让事件发送成功代表状态提交成功。**

最简单的做法是先完成关键状态的持久化，再发送对应的完成事件：

```python
# 1. 保存消息和任务状态
await save_message(run_id, final_message)
await mark_run_completed(run_id)

# 2. 再通知客户端
yield {
    "event": "done",
    "data": {"run_id": run_id}
}
```

不过，这还不是严格的原子操作。如果数据库提交成功后、SSE 发送前进程崩溃，客户端仍然可能收不到完成事件；如果两个数据库操作分开提交，也可能出现部分写入。

对于需要更强可靠性的场景，可以采用 **Transactional Outbox**：把消息、Run 状态和待发布事件放在同一个数据库事务中提交，再由独立的发布流程投递事件，并通过事件 ID 做幂等处理。

这样，即使 SSE 连接断开，或者事件投递过程中发生重试，也能根据数据库中已经提交的状态进行恢复。

这里不展开具体实现了，只需要记住：SSE 的 `done` 是一个通知，不代表 Agent Run 的持久化完成状态。 

### SSE 断开之后，Agent 还在运行吗？

现在回到最开始的 Agent Loop。假设我们直接把 Agent 的执行过程放进 SSE Generator：

```
async def generate():
    async for event in agent.run_stream():
        yield event

return EventSourceResponse(generate())
```

这段代码看起来非常合理：Agent 产生事件，SSE 负责发送事件。

但这里存在一个隐含的关系：

**Agent 的执行被绑定到了 HTTP 响应的生命周期上。**

当客户端断开连接时，响应任务可能被取消，而取消又可能沿着协程调用链传递到 `agent.run_stream()`。

如果 Agent 正在等待 LLM 输出，模型请求可能被中断。

如果 Agent 正在调用外部工具，取消是否生效则取决于工具的实现。对于已经提交的外部操作，即使本地协程被取消，也不意味着外部操作会自动回滚。

于是，一个简单的页面刷新，就可能影响 Agent 的实际执行。

当然，我们可以使用 `asyncio.create_task()`，把 Agent 放到单独的任务中执行，再通过 Queue 将事件传给 SSE。

但这依然不是完整的长任务解决方案：进程重启后任务怎么办？事件保存在哪里？多个 Worker 如何协作？取消和重试又如何处理？

这些问题已经超出了 SSE 的职责。

**SSE 负责传输事件，但不应该负责管理 Agent 的生命周期。**

对于简单的聊天补全，将模型生成与 HTTP 请求绑定可能完全合理。

而对于需要持续运行、支持中断与恢复的长任务 Agent，就需要把执行与事件订阅分离。

至此，我们从一个简单的 `StreamingResponse` 出发，逐步遇到了流式协议、连接管理、消息恢复和任务生命周期等问题。

SSE 本身并不复杂，但一个可靠的 Agent 系统远不止是把 LLM Token 通过 HTTP 发给前端。

这也是整个系列接下来要讨论的问题：如何让 Agent 在不可靠的网络、不确定的模型输出和可能失败的工具调用之间，仍然可靠地完成任务。

下一篇我们就从 Agent 的生命周期开始，讨论如何让一个简单的 Agent Loop 真正成为可恢复、可控制的长任务系统。
 
















