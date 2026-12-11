---
title: "深入浅出Python 异步与协程"
date: "2026-02-28"
tags: ["Python", "Async"]
 
--- 


## Python异步编程

如果你从 Java 过来，你应该长期都在用操作系统线程处理高并发，他是真的内核线程，很重但是稳如老狗。 

在 Python 里，因为GIL的原因，导致多线程无法并行执行CPU任务，所以被迫大量使用协程（async/await)来高并发处理I/O

### 和Java的简单对比 

在 Java 里，每个线程同样有独立的内存栈和上下文，但只要你的机器是多核 CPU，Java 线程可以真的由操作系统分配到不同的核心上“同时”跑，实现真正的多核并行计算。这是 Java 多线程高性能的关键。

但 Python（CPython）的多线程由于 GIL 限制，始终只能有一个线程在执行 Python 字节码，所以没法像 Java 那样并行利用多核资源。即：

- **线程属于重量级资源**：每个线程都需要独立的内存栈和上下文切换，成千上万个线程时，系统调度成本和内存消耗非常高

- **GIL（全局解释器锁）限制**：Python 的 CPython 实现里，GIL 导致即使多线程也无法实现真正的多核并行。线程只能轮流占用解释器，CPU 密集型任务效率并不高。


|          | Java 多线程                         | Python 协程 (asyncio)          |
| -------- | ------------------------------------ | ---------------------------- |
| **调度者**  | **操作系统内核** (Linux内核的CFS调度器)          | **Python事件循环** (运行在用户态)      |
| **切换时机** | 时间片用完 / 线程主动阻塞                       | `await` 一个I/O操作 (主动让出)       |
| **切换成本** | **高** (需要陷入内核态、保存/恢复大量寄存器、CPU缓存可能失效) | **极低** (只在用户态保存少量上下文，类似函数调用) |
| **数量级**  | 数千个线程就会导致系统崩溃 (内存~1MB/线程)            | 轻松数十万协程 (内存~几KB/协程)          |
 
### Python 协程 

为了解决高并发IO场景下的大量连接和阻塞等待，**协程被引入**。协程是轻量级的“用户态线程”，由解释器或事件循环在应用层调度执行，不需要依赖操作系统，实现快速切换、非常低的资源开销。Python 早期有 `yield`、`greenlet` 等自制协程方案，后来标准化为 `asyncio` + `async/await` 语法。
 
> 简单来说，协程就是一个线程Thread通过事件循环event loop模拟出多个线程并发的效果

#### async/await 

Python协程核心就是 async / await 两个关键字

两种用法：
1、`async def`定义的函数是一个`coroutine`，这个函数内部可以用`await`关键字
2、使用`async def`定义的函数，调用之后返回的值，是一个`coroutine`对象，可以被用于`await`或者`asyncio.run`等 

例如下面的代码：不写 `async def` 的话，调用就会立刻执行；写成 `async def` 后，调用得到的是一个「协程对象」，要交给 `asyncio.run()` 或在里面 `await` 才会真正执行。`asyncio.run(main())` 会帮你把事件循环拉起来、把 `main()` 跑完、再关掉循环。

```python
import asyncio

async def say_hello():
	"""一个协程函数：调用他不会立即执行，而是返回一个协程对象"""
    print("Hello") 
    await asyncio.sleep(0)   # 挂起当前协程，让出控制权交给事件循环
    print("World")  

async def main():
    co = say_hello()
    print(type(co))   # <class 'coroutine'> 协程对象 
    await co

if __name__ == "__main__":
    asyncio.run(main()) # 协程对象必须被await 或者 包装成Task才会真正运行 
```


这里的**asyncio**是Python 标准库的异步 I/O 框架， 用来实现事件循环（单线程调度器），轮转执行就绪协程。

**事件循环**是一个在单线程里不断转的循环：看看有没有协程可以跑、有没有 I/O 或定时器已经就绪，有就执行或恢复对应的协程，执行到它再次 `await` 或结束，再去看下一批。 


**事件循环底层**  
Python 的 asyncio 用的是标准库里的 `selectors` 做 I/O 多路复用。

在不同系统上会自动选不同的实现：
Linux 上一般是 `epoll`，
macOS/BSD 上是 `kqueue`，
Windows 上是 `select` 或 IOCP。

简单说就是：一个线程通过一次系统调用同时盯着很多个文件描述符（比如网络连接），哪个有数据了或超时了，就通知事件循环，事件循环再去恢复对应的协程。这样单线程就能同时推进大量 I/O 任务，而不需要开很多线程。


**await**是异步等待运算符，用来挂起当前协程的执行，并返回该对象的结果，在挂起期间，控制权会交给驱动该协程的事件循环。

在语法上 `result = await some_async_thing()` , await做了三件事： 
1. **执行** `some_async_thing()`，得到一个可等待对象（协程/Future/Task）；
2. **挂起**当前协程，把控制权**交还给事件循环**（其他任务可以运行）；
3. 当那个对象**完成**后，**恢复**当前协程，把结果赋给 `result`，继续往下走。

*注 : `await` 只能在 `async` 函数里用 ， 因为await要挂起整个协程，普通函数没这个能力。


**并发执行多个协程** 

下面 A、B、C 三个「任务」是同时挂到事件循环上的。你会看到 B 先结束（1 秒），再 A（2 秒），再 C（3 秒），总耗时约 3 秒而不是 6 秒。`create_task` 把协程交给事件循环去调度，立刻返回；`gather` 等这几个任务都跑完，把结果收成一个列表。

```python
import asyncio

async def fetch(name, sec):
    print(f"  [{name}] 开始，等 {sec}s")
    await asyncio.sleep(sec)
    print(f"  [{name}] 结束")
    return name

async def main():
    t1 = asyncio.create_task(fetch("A", 2))
    t2 = asyncio.create_task(fetch("B", 1))
    t3 = asyncio.create_task(fetch("C", 3))
    results = await asyncio.gather(t1, t2, t3)
    print("结果:", results)

if __name__ == "__main__":
    asyncio.run(main())
```

在Python中真正并发的对象是任务(Task)，当我们对一个Task进行await的时候，event loop开始调度当前可以执行的全部任务，直到Task结束


####  错误示例

异步编程常见的错误有

一、以为是并行的串行写法；
``` python

# ❌ 错误：虽然是异步函数，但串行执行
async def process(applicants):
    results = []
    for a in applicants:
        score = await fetch_score(a)  # 逐个等待
        results.append(score)
    return results

# ✅ 正确：真正并发
async def process(applicants):
    tasks = [fetch_score(a) for a in applicants]
    results = await asyncio.gather(*tasks)  # 同时执行
    return results

```

二、忘记await

``` python
# ❌ 错误
async def get_user():
    result = session.execute(select(User))  # 返回协程对象，不是结果
    return result

# ✅ 正确
async def get_user():
    result = await session.execute(select(User))  # 必须 await
    return result
```

三、在异步函数中调用同步代码

``` python
# ❌ 错误：time.sleep 会阻塞事件循环
async def bad():
    time.sleep(1)  # 阻塞整个事件循环
    return "done"

# ✅ 正确：用 asyncio.sleep
async def good():
    await asyncio.sleep(1)  # 让出控制权
    return "done"

```

四、在普通函数中使用async with
```python
# ❌ 错误
def get_user():
    async with AsyncSessionLocal() as session:  # 语法错误
        return await session.execute(...)

# ✅ 正确：必须用 async def
async def get_user():
    async with AsyncSessionLocal() as session:
        return await session.execute(...)

```

五、在析构、构造函数中使用asyncio.run()

```python
# ❌ 错误：在析构函数中运行异步代码
def __del__(self):
    asyncio.run(self.close())  # RuntimeError!

# ✅ 正确：使用异步上下文管理器
async def __aenter__(self):
    return self

async def __aexit__(self, *args):
    await self.close()

```
`__init__` 不能用异步

、 `__del__` 函数 在垃圾回收时调用，什么时候回收不确定：
1. 可能程序已经要退出了
2. 可能事件循环已经关闭了
3. 可能在任意线程中调用
asyncio.run() 必须在主线程中运行，不确定的环境里运行 asyncio.run() 会导致各种奇怪错误


 
https://docs.python.org/zh-cn/3.13/howto/a-conceptual-overview-of-asyncio.html

## yield 

> 顺便补补基础 

yield 是python中用来定义生成器的关键字，和return类似，他们都在函数中履行着返回结果的职责

但和return不同的是，return的函数直接返回所有结果，程序不再运行，并销毁局部变量。

而yield的函数则返回一个可迭代的generator（生成器）对象，可以用for循环或者next()方法遍历生成器对象来提取结果。它的作用是**暂停函数执行并返回一个值，下次调用时从暂停处恢复**。

经典的例子就是使用yield生成斐波那契数列 ，这种写法非常节省内存，因为不会一次性生成所有值。

```python
def fab(max): 
    n, a, b = 0, 0, 1 
    while n < max: 
        yield b      # 使用 yield
        # print b 
        a, b = b, a + b 
        n = n + 1
 
for n in fab(5): 
    print n
```
 