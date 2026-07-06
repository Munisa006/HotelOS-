import heapq
import itertools
from typing import Optional
from shared.constants import URGENCY_RANK
from shared.models import MaintenanceIssue

class MaintenancePriorityQueue:
    """Heap-based priority queue. Lower priority value = served first."""

    def __init__(self):
        self._heap = []
        self._counter = itertools.count()  # FIFO tiebreaker

    def push(self, issue: MaintenanceIssue) -> None:
        urgency = (issue.urgency.value
                   if hasattr(issue.urgency, "value") else issue.urgency)
        priority = URGENCY_RANK.get(urgency, 99)
        heapq.heappush(self._heap, (priority, next(self._counter), issue))

    def pop(self) -> Optional[MaintenanceIssue]:
        if not self._heap:
            return None
        _, _, issue = heapq.heappop(self._heap)
        return issue

    def peek(self) -> Optional[MaintenanceIssue]:
        return self._heap[0][2] if self._heap else None

    def all_issues(self):
        return [item[2] for item in sorted(self._heap)]

    def remove(self, issue_id: str) -> Optional[MaintenanceIssue]:
        for index, item in enumerate(self._heap):
            if item[2].issue_id == issue_id:
                _, _, issue = self._heap.pop(index)
                heapq.heapify(self._heap)
                return issue
        return None

    def __len__(self):
        return len(self._heap)
