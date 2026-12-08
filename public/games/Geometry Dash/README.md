# Geometry Dash

Rehosted from [Ale7208/Geometry-Dash-Webport](https://github.com/Ale7208/Geometry-Dash-Webport) with the repository owner’s permission, as reported by the ROKI owner.

The original webport is preserved. Its required game-data files are mirrored in this folder under `assets/`, so the game’s runtime no longer needs jsDelivr or raw GitHub for those files. Online levels, events, and account requests use a narrow same-origin ROKI relay to RobTop’s API; they still require the upstream game service and internet access. The game defaults to a 720p render buffer on devices reporting four or fewer CPU threads or 4 GB or less of memory, while the in-game quality control can override it.

The nested ROKI service worker is scoped to this game folder.
