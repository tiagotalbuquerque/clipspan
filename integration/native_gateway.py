import asyncio
import socket
import sys
from gateway.platforms.api_server import APIServerAdapter, PlatformConfig


async def main():
    with socket.socket() as s:
        s.bind(('127.0.0.1', int(sys.argv[1]) if len(sys.argv) > 1 else 0))
        port = s.getsockname()[1]
    server = APIServerAdapter(PlatformConfig(enabled=True, extra={'host': '127.0.0.1', 'port': port}))
    assert await server.connect()
    print(f'READY {port}', flush=True)
    await asyncio.Event().wait()


asyncio.run(main())
