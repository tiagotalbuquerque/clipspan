import asyncio
import socket
from gateway.platforms.api_server import APIServerAdapter, PlatformConfig


async def main():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
    server = APIServerAdapter(PlatformConfig(enabled=True, extra={'host': '127.0.0.1', 'port': port}))
    assert await server.connect()
    print(f'READY {port}', flush=True)
    await asyncio.Event().wait()


asyncio.run(main())
