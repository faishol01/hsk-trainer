"""Compute untangled initial [x, y] positions for data/vocabulary.mjs.

Minimizes edge crossings, edge lengths, and node overlaps using:
  1. Connected-component separation (giant component, small components, isolated nodes)
  2. High-degree hub BFS-tree initialization (removes global tangles immediately)
  3. Multi-phase grid-accelerated force-directed relaxation + explicit hub-hub repulsion
  4. Overlap-removal and local edge-shortening passes
  5. Compact shelf packing for small components and isolated words

Run from any directory (no third-party Python dependencies):
    python src/compute_positions.py
"""

from __future__ import annotations

import argparse
import json
import math
import random
import time
from collections import defaultdict, deque
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_mjs_export(path: Path, export_name: str):
    text = path.read_text(encoding="utf-8")
    idx = text.find(f"export const {export_name}")
    if idx < 0:
        raise ValueError(f"Export {export_name!r} not found in {path}")
    eq = text.find("=", idx)
    body = text[eq + 1 :].strip().rstrip(";").strip()
    return json.loads(body)


def write_positions_mjs(path: Path, positions: list[list[int]]) -> None:
    path.write_text(
        "// Authoritative viewer data; preserve IDs and parallel coordinate alignment.\n"
        f"export const initialPositions = {json.dumps(positions, ensure_ascii=False, separators=(',', ':'))};\n",
        encoding="utf-8",
    )


def build_graph(vocab: list[list[str]]) -> tuple[list[tuple[int, int]], list[list[int]]]:
    """Build exact undirected edges matching assets/js/relationships.mjs."""
    n = len(vocab)
    words = [row[0] for row in vocab]
    pinyins = [row[1].strip().lower() for row in vocab]

    # Map every substring that equals some vocabulary word to its node indices.
    by_word: dict[str, list[int]] = defaultdict(list)
    for i, w in enumerate(words):
        if w:
            by_word[w].append(i)

    edge_set: set[tuple[int, int]] = set()
    for j, target in enumerate(words):
        tlen = len(target)
        # Containment edges: any proper substring a in target that is also a vocab word
        seen_sub: set[str] = set()
        for start in range(tlen):
            for end in range(start + 1, tlen + 1):
                if start == 0 and end == tlen:
                    continue
                sub = target[start:end]
                if sub in seen_sub:
                    continue
                seen_sub.add(sub)
                if sub in by_word:
                    for i in by_word[sub]:
                        if i != j:
                            a, b = (i, j) if i < j else (j, i)
                            edge_set.add((a, b))

    # Different-reading edges (same Hanzi, different pinyin)
    for w, idxs in by_word.items():
        if len(idxs) < 2:
            continue
        for p in range(len(idxs)):
            for q in range(p + 1, len(idxs)):
                i, j = idxs[p], idxs[q]
                if pinyins[i] != pinyins[j]:
                    a, b = (i, j) if i < j else (j, i)
                    edge_set.add((a, b))

    edges = sorted(edge_set)
    adj: list[list[int]] = [[] for _ in range(n)]
    for u, v in edges:
        adj[u].append(v)
        adj[v].append(u)
    return edges, adj


def find_components(n: int, adj: list[list[int]]) -> list[list[int]]:
    seen = [False] * n
    comps: list[list[int]] = []
    for i in range(n):
        if seen[i]:
            continue
        seen[i] = True
        q = deque([i])
        comp: list[int] = []
        while q:
            u = q.popleft()
            comp.append(u)
            for v in adj[u]:
                if not seen[v]:
                    seen[v] = True
                    q.append(v)
        comps.append(comp)
    comps.sort(key=len, reverse=True)
    return comps


def edge_length_stats(edges: list[tuple[int, int]], pos: list[list[float]] | list[list[int]]) -> dict:
    if not edges:
        return dict(avg=0.0, median=0.0, p95=0.0, max=0.0)
    lens = sorted(math.hypot(pos[u][0] - pos[v][0], pos[u][1] - pos[v][1]) for u, v in edges)
    return dict(
        avg=sum(lens) / len(lens),
        median=lens[len(lens) // 2],
        p95=lens[int(len(lens) * 0.95)],
        max=lens[-1],
    )


def segments_cross(ax: float, ay: float, bx: float, by: float, cx: float, cy: float, dx: float, dy: float) -> bool:
    if max(ax, bx) < min(cx, dx) or max(cx, dx) < min(ax, bx):
        return False
    if max(ay, by) < min(cy, dy) or max(cy, dy) < min(ay, by):
        return False

    def orient(px, py, qx, qy, rx, ry):
        return (qx - px) * (ry - py) - (qy - py) * (rx - px)

    o1 = orient(ax, ay, bx, by, cx, cy)
    o2 = orient(ax, ay, bx, by, dx, dy)
    o3 = orient(cx, cy, dx, dy, ax, ay)
    o4 = orient(cx, cy, dx, dy, bx, by)
    return (o1 > 0) != (o2 > 0) and (o3 > 0) != (o4 > 0)


def sample_crossings(
    edges: list[tuple[int, int]],
    pos: list[list[float]] | list[list[int]],
    sample_size: int = 800,
    seed: int = 42,
) -> tuple[int, float]:
    """Estimate edge crossings using a deterministic edge sample."""
    m = len(edges)
    if m < 2:
        return 0, 0.0
    rng = random.Random(seed)
    idx = list(range(m))
    if m > sample_size:
        idx = rng.sample(idx, sample_size)
    k = len(idx)
    crossings = 0
    for a_i in range(k):
        u1, v1 = edges[idx[a_i]]
        ax, ay = pos[u1]
        bx, by = pos[v1]
        for b_i in range(a_i + 1, k):
            u2, v2 = edges[idx[b_i]]
            if u1 == u2 or u1 == v2 or v1 == u2 or v1 == v2:
                continue
            cx, cy = pos[u2]
            dx, dy = pos[v2]
            if segments_cross(ax, ay, bx, by, cx, cy, dx, dy):
                crossings += 1
    total_pairs = m * (m - 1) / 2
    sample_pairs = k * (k - 1) / 2
    estimated_total = crossings * (total_pairs / sample_pairs) if sample_pairs else 0.0
    return crossings, estimated_total


def init_radial_bfs(comp: list[int], adj: list[list[int]], seed: int = 42) -> tuple[dict[int, float], dict[int, float]]:
    """Place giant component via degree-weighted BFS radial tree so families start grouped."""
    rng = random.Random(seed)
    in_comp = set(comp)
    # Start from the highest-degree node (deterministic tie-break by node id)
    root = max(comp, key=lambda u: (len(adj[u]), -u))

    # Build spanning tree with children ordered by degree so heavy subtrees spread evenly
    parent: dict[int, int | None] = {root: None}
    children: dict[int, list[int]] = defaultdict(list)
    q = deque([root])
    while q:
        u = q.popleft()
        nbrs = sorted((v for v in adj[u] if v in in_comp and v not in parent), key=lambda v: (-len(adj[v]), v))
        for v in nbrs:
            parent[v] = u
            children[u].append(v)
            q.append(v)

    # Compute subtree sizes bottom-up (iterative post-order)
    order: list[int] = []
    stack = [root]
    while stack:
        u = stack.pop()
        order.append(u)
        stack.extend(children[u])
    sub_size: dict[int, int] = {}
    for u in reversed(order):
        sub_size[u] = 1 + sum(sub_size[c] for c in children[u])

    xs: dict[int, float] = {root: 0.0}
    ys: dict[int, float] = {root: 0.0}
    angles: dict[int, tuple[float, float]] = {root: (0.0, 2.0 * math.pi)}
    depth: dict[int, int] = {root: 0}

    q = deque([root])
    while q:
        u = q.popleft()
        kids = children[u]
        if not kids:
            continue
        a0, a1 = angles[u]
        span = a1 - a0
        total_w = sum(math.pow(sub_size[c], 0.72) for c in kids)
        cur = a0
        step_r = 260.0 + 38.0 * math.sqrt(len(kids))
        if depth[u] == 0:
            step_r = 520.0
        for c in kids:
            w = math.pow(sub_size[c], 0.72)
            c_span = span * (w / total_w)
            mid = cur + c_span * 0.5
            r = step_r + rng.uniform(-18.0, 18.0)
            xs[c] = xs[u] + r * math.cos(mid)
            ys[c] = ys[u] + r * math.sin(mid)
            angles[c] = (cur, cur + c_span)
            depth[c] = depth[u] + 1
            cur += c_span
            q.append(c)

    return xs, ys


def layout_giant_component(
    comp: list[int],
    adj: list[list[int]],
    *,
    iterations: int = 220,
    spring_len: float = 155.0,
    min_dist: float = 95.0,
) -> tuple[dict[int, float], dict[int, float]]:
    """Multi-phase grid-accelerated force-directed layout with hub-hub repulsion."""
    xs_map, ys_map = init_radial_bfs(comp, adj)
    # Remap to dense arrays 0..k-1 for speed
    k = len(comp)
    idx_of = {u: i for i, u in enumerate(comp)}
    x = [xs_map[u] for u in comp]
    y = [ys_map[u] for u in comp]
    deg = [len(adj[u]) for u in comp]
    local_edges: list[tuple[int, int]] = []
    for u in comp:
        iu = idx_of[u]
        for v in adj[u]:
            iv = idx_of.get(v)
            if iv is not None and iu < iv:
                local_edges.append((iu, iv))

    hubs = [i for i in range(k) if deg[i] >= 8]
    hub_set = set(hubs)
    dx = [0.0] * k
    dy = [0.0] * k

    # Adaptive repulsion radius shrinks as the graph settles
    for it in range(iterations):
        t = it / max(1, iterations - 1)
        # Cooling step cap
        max_step = 320.0 * (1.0 - 0.88 * t) + 18.0
        cell_size = 520.0 if t < 0.35 else 380.0 if t < 0.7 else 280.0
        rep_cutoff = cell_size * 1.45
        rep_cutoff_sq = rep_cutoff * rep_cutoff
        rep_k = (240000.0 if t < 0.4 else 145000.0 if t < 0.75 else 85000.0)
        att_k = 0.09 if t < 0.5 else 0.14
        grav = 0.0045 if t < 0.6 else 0.0022

        for i in range(k):
            dx[i] = 0.0
            dy[i] = 0.0

        # 1. Explicit hub-hub repulsion (spreads major character families apart)
        if len(hubs) > 1:
            hub_rep = 1100000.0 if t < 0.5 else 550000.0
            for a_i in range(len(hubs)):
                i = hubs[a_i]
                xi, yi, di = x[i], y[i], deg[i]
                for b_i in range(a_i + 1, len(hubs)):
                    j = hubs[b_i]
                    vx = xi - x[j]
                    vy = yi - y[j]
                    d2 = vx * vx + vy * vy + 100.0
                    if d2 > 3600.0 * 3600.0:
                        continue
                    d = math.sqrt(d2)
                    w = math.sqrt(di * deg[j]) * 0.28
                    f = (hub_rep * w) / d2
                    fx = (vx / d) * f
                    fy = (vy / d) * f
                    dx[i] += fx
                    dy[i] += fy
                    dx[j] -= fx
                    dy[j] -= fy

        # 2. Local grid-accelerated repulsion
        inv_cell = 1.0 / cell_size
        grid: dict[tuple[int, int], list[int]] = defaultdict(list)
        for i in range(k):
            cx = int(math.floor(x[i] * inv_cell))
            cy = int(math.floor(y[i] * inv_cell))
            grid[(cx, cy)].append(i)

        neighbor_offsets = (
            (0, 0),
            (1, 0),
            (0, 1),
            (1, 1),
            (-1, 1),
        )
        for (cx, cy), cell_nodes in grid.items():
            for ox, oy in neighbor_offsets:
                other = grid.get((cx + ox, cy + oy))
                if not other:
                    continue
                same = ox == 0 and oy == 0
                for ii, i in enumerate(cell_nodes):
                    start_j = ii + 1 if same else 0
                    xi, yi = x[i], y[i]
                    di = 1.0 + 0.14 * deg[i]
                    for jj in range(start_j, len(other)):
                        j = other[jj]
                        vx = xi - x[j]
                        vy = yi - y[j]
                        d2 = vx * vx + vy * vy
                        if d2 >= rep_cutoff_sq:
                            continue
                        if d2 < 1.0:
                            vx = (i % 7 - 3) * 0.5 + 0.3
                            vy = (j % 7 - 3) * 0.5 - 0.3
                            d2 = vx * vx + vy * vy
                        d = math.sqrt(d2)
                        dj = 1.0 + 0.14 * deg[j]
                        f = (rep_k * di * dj) / (d2 + 400.0)
                        if d < min_dist:
                            f += (min_dist - d) * 3.2
                        fx = (vx / d) * f
                        fy = (vy / d) * f
                        dx[i] += fx
                        dy[i] += fy
                        dx[j] -= fx
                        dy[j] -= fy

        # 3. Spring attraction along edges (degree-aware target length)
        for i, j in local_edges:
            vx = x[j] - x[i]
            vy = y[j] - y[i]
            d = math.hypot(vx, vy)
            if d < 1e-4:
                continue
            target = spring_len + 10.0 * math.sqrt(max(deg[i], deg[j]))
            diff = d - target
            f = att_k * diff
            if diff > 0:
                # Extra pull on very long tangled edges so they collapse cleanly
                f += 0.00018 * diff * min(diff, 2200.0)
            fx = (vx / d) * f
            fy = (vy / d) * f
            # Slightly damp hub movement so leaves orbit cleanly around their hubs
            wi = 0.55 if i in hub_set else 1.0
            wj = 0.55 if j in hub_set else 1.0
            dx[i] += fx * wi
            dy[i] += fy * wi
            dx[j] -= fx * wj
            dy[j] -= fy * wj

        # 4. Gentle gravity + apply bounded step
        for i in range(k):
            dx[i] -= x[i] * grav
            dy[i] -= y[i] * grav
            step = math.hypot(dx[i], dy[i])
            if step > max_step:
                scale = max_step / step
                x[i] += dx[i] * scale
                y[i] += dy[i] * scale
            else:
                x[i] += dx[i]
                y[i] += dy[i]

    # 5. Overlap-removal pass so labels never sit on top of each other
    inv_min = 1.0 / (min_dist * 1.1)
    for _ in range(28):
        grid = defaultdict(list)
        for i in range(k):
            grid[(int(math.floor(x[i] * inv_min)), int(math.floor(y[i] * inv_min)))].append(i)
        moved = False
        for (cx, cy), cell_nodes in grid.items():
            for ox, oy in ((0, 0), (1, 0), (0, 1), (1, 1), (-1, 1)):
                other = grid.get((cx + ox, cy + oy))
                if not other:
                    continue
                same = ox == 0 and oy == 0
                for ii, i in enumerate(cell_nodes):
                    start_j = ii + 1 if same else 0
                    for jj in range(start_j, len(other)):
                        j = other[jj]
                        vx = x[i] - x[j]
                        vy = y[i] - y[j]
                        d = math.hypot(vx, vy)
                        if d < min_dist:
                            moved = True
                            if d < 1e-3:
                                ang = (i * 2.39996) % (2.0 * math.pi)
                                vx, vy, d = math.cos(ang), math.sin(ang), 1.0
                            push = (min_dist - d) * 0.52
                            px, py = (vx / d) * push, (vy / d) * push
                            x[i] += px
                            y[i] += py
                            x[j] -= px
                            y[j] -= py
        if not moved:
            break

    # Center giant component at origin
    avg_x = sum(x) / k
    avg_y = sum(y) / k
    return ({comp[i]: x[i] - avg_x for i in range(k)}, {comp[i]: y[i] - avg_y for i in range(k)})


def layout_small_component(comp: list[int], adj: list[list[int]], spacing: float = 140.0) -> list[tuple[float, float]]:
    m = len(comp)
    if m == 1:
        return [(0.0, 0.0)]
    if m == 2:
        return [(-spacing * 0.5, 0.0), (spacing * 0.5, 0.0)]
    # Place highest-degree hub at center if star-like, else clean circle
    hub_idx = max(range(m), key=lambda idx: len(adj[comp[idx]]))
    in_comp = set(comp)
    hub_deg_in = sum(1 for v in adj[comp[hub_idx]] if v in in_comp)
    coords: list[tuple[float, float]] = [(0.0, 0.0)] * m
    if hub_deg_in >= m - 1:
        ring = [i for i in range(m) if i != hub_idx]
        r = spacing
        for pos_i, node_idx in enumerate(ring):
            ang = 2.0 * math.pi * pos_i / len(ring)
            coords[node_idx] = (r * math.cos(ang), r * math.sin(ang))
    else:
        r = spacing / (2.0 * math.sin(math.pi / m))
        for i in range(m):
            ang = 2.0 * math.pi * i / m
            coords[i] = (r * math.cos(ang), r * math.sin(ang))
    return coords


def compute_positions(vocab: list[list[str]], *, iterations: int = 220) -> tuple[list[list[int]], dict]:
    t0 = time.perf_counter()
    n = len(vocab)
    edges, adj = build_graph(vocab)
    comps = find_components(n, adj)

    giant = comps[0]
    small = [c for c in comps[1:] if len(c) >= 2]
    isolated = [c[0] for c in comps[1:] if len(c) == 1]

    px = [0.0] * n
    py = [0.0] * n

    gx, gy = layout_giant_component(giant, adj, iterations=iterations)
    for u in giant:
        px[u] = gx[u]
        py[u] = gy[u]

    giant_min_x = min(px[u] for u in giant)
    giant_max_x = max(px[u] for u in giant)
    giant_max_y = max(py[u] for u in giant)
    band_width = max(4800.0, (giant_max_x - giant_min_x) * 0.9)
    start_x = (giant_min_x + giant_max_x) * 0.5 - band_width * 0.5

    # Shelf-pack small connected components below the giant component
    cur_x = start_x
    cur_y = giant_max_y + 420.0
    row_h = 0.0
    for c in small:
        coords = layout_small_component(c, adj, spacing=135.0)
        xs = [pt[0] for pt in coords]
        ys = [pt[1] for pt in coords]
        cw = (max(xs) - min(xs)) + 260.0
        ch = (max(ys) - min(ys)) + 260.0
        if cur_x + cw > start_x + band_width and cur_x > start_x:
            cur_x = start_x
            cur_y += row_h
            row_h = 0.0
        ox = cur_x + cw * 0.5 - (min(xs) + max(xs)) * 0.5
        oy = cur_y + ch * 0.5 - (min(ys) + max(ys)) * 0.5
        for u, (lx, ly) in zip(c, coords):
            px[u] = lx + ox
            py[u] = ly + oy
        cur_x += cw
        row_h = max(row_h, ch)

    # Neatly arrange isolated words in a compact grid sorted by (level, pinyin, word)
    iso_sorted = sorted(isolated, key=lambda u: (vocab[u][4], vocab[u][1].lower(), vocab[u][0]))
    iso_spacing_x = 180.0
    iso_spacing_y = 115.0
    cols = max(12, int(band_width // iso_spacing_x))
    iso_start_y = cur_y + row_h + 260.0
    iso_width = (cols - 1) * iso_spacing_x
    iso_start_x = (giant_min_x + giant_max_x) * 0.5 - iso_width * 0.5
    for idx, u in enumerate(iso_sorted):
        r, c = divmod(idx, cols)
        px[u] = iso_start_x + c * iso_spacing_x
        py[u] = iso_start_y + r * iso_spacing_y

    positions = [[int(round(px[i])), int(round(py[i]))] for i in range(n)]
    elapsed = time.perf_counter() - t0
    stats = dict(
        nodes=n,
        edges=len(edges),
        giant_size=len(giant),
        small_components=len(small),
        isolated=len(isolated),
        elapsed_sec=elapsed,
        edge_lengths=edge_length_stats(edges, positions),
        crossings=sample_crossings(edges, positions),
    )
    return positions, stats


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vocab", type=Path, default=ROOT / "data/vocabulary.mjs")
    parser.add_argument("--output", type=Path, default=ROOT / "data/initial-positions.mjs")
    parser.add_argument("--iterations", type=int, default=220)
    args = parser.parse_args()

    vocab = load_mjs_export(args.vocab, "data")
    edges, _ = build_graph(vocab)
    old_pos = load_mjs_export(args.output, "initialPositions") if args.output.exists() else None
    if old_pos and len(old_pos) == len(vocab):
        old_len = edge_length_stats(edges, old_pos)
        old_sc, old_est = sample_crossings(edges, old_pos)
        old_xs = [p[0] for p in old_pos]
        old_ys = [p[1] for p in old_pos]
        print("BEFORE:")
        print(f"  bbox        : x=[{min(old_xs)}, {max(old_xs)}], y=[{min(old_ys)}, {max(old_ys)}]")
        print(f"  edge length : avg={old_len['avg']:.0f}, median={old_len['median']:.0f}, p95={old_len['p95']:.0f}, max={old_len['max']:.0f}")
        print(f"  crossings   : {old_sc} in 800-edge sample (est total ~{old_est:,.0f})")

    positions, stats = compute_positions(vocab, iterations=args.iterations)
    write_positions_mjs(args.output, positions)

    new_len = stats["edge_lengths"]
    new_sc, new_est = stats["crossings"]
    new_xs = [p[0] for p in positions]
    new_ys = [p[1] for p in positions]
    print(f"\nAFTER ({stats['elapsed_sec']:.1f}s):")
    print(f"  components  : giant={stats['giant_size']}, small={stats['small_components']}, isolated={stats['isolated']}")
    print(f"  bbox        : x=[{min(new_xs)}, {max(new_xs)}], y=[{min(new_ys)}, {max(new_ys)}]")
    print(f"  edge length : avg={new_len['avg']:.0f}, median={new_len['median']:.0f}, p95={new_len['p95']:.0f}, max={new_len['max']:.0f}")
    print(f"  crossings   : {new_sc} in 800-edge sample (est total ~{new_est:,.0f})")


if __name__ == "__main__":
    main()
