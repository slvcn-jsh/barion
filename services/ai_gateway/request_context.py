"""Task-local wall-clock budgets shared by retries, fallback and diagnostics."""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from time import monotonic
from typing import Callable


@dataclass(frozen=True)
class RequestBudget:
    request_id: str
    deadline: float
    clock: Callable[[], float] = monotonic

    def remaining(self) -> float:
        return max(0.0, self.deadline - self.clock())


ACTIVE_BUDGET: ContextVar[RequestBudget | None] = ContextVar("barion_provider_budget", default=None)


@contextmanager
def use_budget(budget: RequestBudget):
    token = ACTIVE_BUDGET.set(budget)
    try:
        yield budget
    finally:
        ACTIVE_BUDGET.reset(token)


def remaining_seconds() -> float | None:
    budget = ACTIVE_BUDGET.get()
    return budget.remaining() if budget else None


def logical_request_id() -> str | None:
    budget = ACTIVE_BUDGET.get()
    return budget.request_id if budget else None
