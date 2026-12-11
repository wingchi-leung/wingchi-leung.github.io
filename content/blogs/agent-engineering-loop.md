---
title: Agent 工程实践：Agent Loop 如何可靠运行？
date: 2026-10-20
tags:
  - Agent
  - AI
  - Backend
---
 ## 从 Agent Loop 说起  
 
 在上一篇中，我们讨论了 SSE，从最初的 Token 流式输出，到断线重连、消息恢复，以及事件与持久化状态的一致性。不过SSE 解决的是 Agent 如何与客户端通信的问题，并不保证 Agent 本身能够可靠地完成任务。

这篇我们的重点放在如何让Agent Loop可靠地运行。 
 
 让我们回到最开始那个简单的 Agent Loop：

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

整个逻辑非常清晰：LLM 负责决策，工具负责执行，执行结果加入上下文，再交给 LLM 继续决策，直到任务完成。

对于简单的问答、工具调用，这样的实现已经足够。

但假设我们要构建一个网站调研 Agent，用户给出一个网站，要求 Agent 分析竞争对手、调研关键词、检查 SEO 问题，最后生成一份完整报告。

整个执行过程可能是这样的：

```text
用户提交调研任务
       │
       ▼
  LLM 分析需求
       │
       ▼
  搜索竞争对手       ✓
       │
       ▼
  抓取网页内容       ✓
       │
       ▼
  分析关键词         ✓
       │
       ▼
  生成 SEO 审计      ✓
       │
       ▼
  写入报告文件       ✓
       │
       ▼
  调用外部 API       ✗ Worker 崩溃
       │
       ▼
     任务中断
```

前面的搜索、分析和报告生成可能已经花了几分钟，消耗了大量 Token 和 API 费用。结果，到了Worker 突然崩溃了。

如果使用最初的 Agent Loop，`messages` 和循环进度都保存在 Python 进程的内存里。进程一旦崩溃，这些状态也就丢失了。

最简单的办法是重新执行整个任务。但这意味着之前完成的搜索、分析和 LLM 调用可能全部重来。而且，更麻烦的不只是时间和成本。

假设 Agent 在崩溃前已经成功调用了某个外部 API，修改了网站内容，但还没来得及把工具结果写入数据库。

重启后，系统并不知道这次调用是否成功。如果再次执行，就可能重复修改数据。

也就是说，**Agent 执行失败与普通函数执行失败，并不完全是一回事。**

普通函数失败后，我们往往可以重新调用它。但 Agent 的执行过程可能持续数分钟，涉及多轮不确定的 LLM 决策，以及具有外部副作用的工具调用。重新执行一次 Agent Loop，甚至不一定会得到相同的决策路径。

当然 ，用try/expect 我们可以给特定的运行部分增加重试，这些手段能处理一部分临时故障，例如 API 超时、网络抖动、服务短暂不可用。但它们不能解决进程崩溃、机器重启等导致执行状态丢失的问题，也无法解决上面提到的重试幂等性的问题。


因此，一个可靠的 Agent 系统，不仅仅能处理错误，还需要处理以下问题：

- **任务的管理：** HTTP 请求结束、用户关闭页面之后，Agent 是否应该继续运行？
- **执行进度保存** 进程重启后，系统如何知道哪些步骤已经完成？
- **操作重试** 对具有外部副作用的工具，如何避免重复执行？
- **用户的干预？** 运行过程中收到新的指令，是排队还是调整方向？

这些问题最后都指向同一个目标：让 Agent 的执行不再完全依赖某个 Python 协程或进程的存活，我们需要把 Agent 从一次函数调用，变成一个**具有独立身份、明确状态、能够被管理和恢复的任务。**





