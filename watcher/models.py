from dataclasses import dataclass
from typing import Optional


@dataclass
class Item:
    source: str            # reddit, news, youtube, polymarket, kalshi
    id: str                # globally unique, prefixed by source
    title: str
    url: str
    ts: float              # unix seconds (published / observed)
    score: int = 0         # upvotes etc.
    kind: str = "post"     # post | news | video | market
    price: Optional[float] = None  # markets: YES probability 0..1
    tag: str = ""          # optional topic hint, e.g. "looksmaxxing" for that subreddit
