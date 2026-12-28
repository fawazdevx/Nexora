"""Remember used signer tokens so each one executes at most once."""

from __future__ import annotations

import sqlite3
import threading
from contextlib import closing
from typing import Protocol


class ReplayStore(Protocol):
    def claim(self, token_id: str, expires_at: int, now_seconds: int) -> bool:
        """Record token_id; return False if it was already used."""


class MemoryReplayStore:
    def __init__(self) -> None:
        self._used: dict[str, int] = {}
        self._lock = threading.Lock()

    def claim(self, token_id: str, expires_at: int, now_seconds: int) -> bool:
        with self._lock:
            self._used = {key: exp for key, exp in self._used.items() if exp + 86_400 > now_seconds}
            if token_id in self._used:
                return False
            self._used[token_id] = expires_at
            return True


class SqliteReplayStore:
    """Durable replay store; survives signer restarts."""

    def __init__(self, path: str) -> None:
        self._path = path
        self._lock = threading.Lock()
        with closing(self._connect()) as conn, conn as db:
            db.execute("create table if not exists used_tokens (token_id text primary key, expires_at integer not null)")

    def claim(self, token_id: str, expires_at: int, now_seconds: int) -> bool:
        with self._lock, closing(self._connect()) as conn, conn as db:
            db.execute("delete from used_tokens where expires_at + 86400 <= ?", (now_seconds,))
            try:
                db.execute("insert into used_tokens (token_id, expires_at) values (?, ?)", (token_id, expires_at))
            except sqlite3.IntegrityError:
                return False
            return True

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(self._path, timeout=10, isolation_level="IMMEDIATE")
