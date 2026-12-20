"""Start a disposable local demo seeded with the same example reservations as the screenshots."""

import sys
import webbrowser
from pathlib import Path

home = Path(__file__).resolve().parent
sys.path.insert(0, str(home / "grader"))
from grade_ui import populated
from host import serve

if __name__ == "__main__":
    label = sys.argv[1] if len(sys.argv) > 1 else ""
    if label not in ("nemo", "muse", "qwen"):
        raise SystemExit("Use python demo.py followed by nemo, muse or qwen")
    with serve(home / "apps" / label) as api:
        if "--empty" not in sys.argv:
            populated(api)
        print("Tilt Rentals is running at", api.url)
        print("Sample data only. This demo uses a temporary database.")
        if "--check" in sys.argv:
            print(len(api.state()), "bookings")
        else:
            webbrowser.open_new_tab(api.url)
            try:
                input("Press Enter here to stop this demo and discard its changes. ")
            except (KeyboardInterrupt, EOFError):
                pass
