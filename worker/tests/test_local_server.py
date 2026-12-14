import threading
from types import SimpleNamespace

from faceo_worker.local_server import QueuePoller


def test_poller_drains_on_start_and_when_woken():
    calls = []
    ran = threading.Event()

    def drain():
        calls.append(1)
        ran.set()
        return [SimpleNamespace(ok=True)]

    poller = QueuePoller(drain, interval=60)  # the timer alone would never fire in this test
    poller.start()
    assert ran.wait(2)
    ran.clear()
    poller.wake()
    assert ran.wait(2)
    poller.stop(timeout=2)
    assert len(calls) >= 2


def test_poller_survives_a_failing_run():
    attempts = []
    second = threading.Event()

    def drain():
        attempts.append(1)
        if len(attempts) == 1:
            raise RuntimeError("network down")
        second.set()
        return []

    poller = QueuePoller(drain, interval=0.05)
    poller.start()
    assert second.wait(2)
    poller.stop(timeout=2)
