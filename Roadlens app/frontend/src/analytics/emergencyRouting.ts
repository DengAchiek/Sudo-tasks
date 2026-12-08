export type RouteAlgorithm = "dijkstra" | "astar";
export type RouteCoordinate = [number, number];

export type PackedGraph = {
  version: number;
  heuristicSpeedMps: number;
  nodes: Array<[number, number]>;
  edges: Array<[number, number, number, number, string]>;
};

type GraphEdge = {
  source: number;
  target: number;
  distanceMeters: number;
  travelSeconds: number;
  shape: string;
};

export type GraphRoute = {
  distanceMeters: number;
  durationSeconds: number;
  coordinates: RouteCoordinate[];
  algorithm: RouteAlgorithm;
  computationMs: number;
  startSnapMeters: number;
  endSnapMeters: number;
};

export type VictoriaRouteGraph = {
  route: (from: RouteCoordinate, to: RouteCoordinate, algorithm: RouteAlgorithm) => GraphRoute | null;
  nodeCount: number;
  edgeCount: number;
};

const GRAPH_URL = "/data/victoria-emergency-road-graph.json.gz";
const MAX_SNAP_METERS = 650;
let graphPromise: Promise<VictoriaRouteGraph> | null = null;

function haversineMeters(from: RouteCoordinate, to: RouteCoordinate) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(to[0] - from[0]);
  const longitudeDelta = radians(to[1] - from[1]);
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(from[0])) * Math.cos(radians(to[0])) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

class MinHeap {
  private entries: Array<{ node: number; priority: number }> = [];

  get size() { return this.entries.length; }

  push(entry: { node: number; priority: number }) {
    const entries = this.entries;
    entries.push(entry);
    let index = entries.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (entries[parent].priority <= entry.priority) break;
      entries[index] = entries[parent];
      index = parent;
    }
    entries[index] = entry;
  }

  pop() {
    const entries = this.entries;
    if (!entries.length) return undefined;
    const first = entries[0];
    const last = entries.pop()!;
    if (entries.length) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        if (left >= entries.length) break;
        const child = right < entries.length && entries[right].priority < entries[left].priority ? right : left;
        if (entries[child].priority >= last.priority) break;
        entries[index] = entries[child];
        index = child;
      }
      entries[index] = last;
    }
    return first;
  }
}

export function buildVictoriaRouteGraph(data: PackedGraph): VictoriaRouteGraph {
  if (data.version !== 1 || data.nodes.length === 0 || data.edges.length === 0) {
    throw new Error("The local Victoria road graph is not in a supported format.");
  }
  const adjacency: GraphEdge[][] = Array.from({ length: data.nodes.length }, () => []);
  for (const [source, target, distanceMeters, travelSeconds, shape] of data.edges) {
    if (!adjacency[source] || !Number.isFinite(travelSeconds) || travelSeconds <= 0) continue;
    adjacency[source].push({ source, target, distanceMeters, travelSeconds, shape });
  }
  const heuristicSpeedMps = Math.max(0.1, data.heuristicSpeedMps);

  function nearestNode(point: RouteCoordinate) {
    let node = -1;
    let distance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < data.nodes.length; index += 1) {
      const candidateDistance = haversineMeters(point, data.nodes[index]);
      if (candidateDistance < distance) {
        node = index;
        distance = candidateDistance;
      }
    }
    return { node, distance };
  }

  function route(from: RouteCoordinate, to: RouteCoordinate, algorithm: RouteAlgorithm): GraphRoute | null {
    const start = nearestNode(from);
    const goal = nearestNode(to);
    if (start.distance > MAX_SNAP_METERS || goal.distance > MAX_SNAP_METERS) return null;

    const startedAt = performance.now();
    const bestTime = new Float64Array(data.nodes.length);
    bestTime.fill(Number.POSITIVE_INFINITY);
    const previousNode = new Int32Array(data.nodes.length);
    previousNode.fill(-1);
    const previousEdge: Array<GraphEdge | null> = Array.from({ length: data.nodes.length }, () => null);
    const queue = new MinHeap();
    bestTime[start.node] = 0;
    queue.push({ node: start.node, priority: 0 });

    while (queue.size) {
      const current = queue.pop()!;
      const currentHeuristic = algorithm === "astar"
        ? haversineMeters(data.nodes[current.node], data.nodes[goal.node]) / heuristicSpeedMps
        : 0;
      if (current.priority > bestTime[current.node] + currentHeuristic + 1e-7) continue;
      if (current.node === goal.node) break;
      const currentCost = bestTime[current.node];
      for (const edge of adjacency[current.node]) {
        const nextCost = currentCost + edge.travelSeconds;
        if (nextCost >= bestTime[edge.target]) continue;
        bestTime[edge.target] = nextCost;
        previousNode[edge.target] = current.node;
        previousEdge[edge.target] = edge;
        const heuristic = algorithm === "astar"
          ? haversineMeters(data.nodes[edge.target], data.nodes[goal.node]) / heuristicSpeedMps
          : 0;
        queue.push({ node: edge.target, priority: nextCost + heuristic });
      }
    }

    if (!Number.isFinite(bestTime[goal.node])) return null;
    const path: GraphEdge[] = [];
    for (let cursor = goal.node; cursor !== start.node;) {
      const edge = previousEdge[cursor];
      const previous = previousNode[cursor];
      if (!edge || previous < 0) return null;
      path.push(edge);
      cursor = previous;
    }
    path.reverse();

    const coordinates: RouteCoordinate[] = [];
    let distanceMeters = 0;
    let durationSeconds = 0;
    for (const edge of path) {
      distanceMeters += edge.distanceMeters;
      durationSeconds += edge.travelSeconds;
      const shape = edge.shape ? edge.shape.split(";").map((pair) => {
        const [longitude, latitude] = pair.split(",").map(Number);
        return [latitude, longitude] as RouteCoordinate;
      }).filter(([latitude, longitude]) => Number.isFinite(latitude) && Number.isFinite(longitude)) : [];
      const sourceCoordinate = data.nodes[edge.source];
      const targetCoordinate = data.nodes[edge.target];
      if (shape.length && haversineMeters(shape[0], sourceCoordinate) > haversineMeters(shape.at(-1)!, sourceCoordinate)) shape.reverse();
      if (!shape.length) shape.push(sourceCoordinate, targetCoordinate);
      for (const coordinate of shape) {
        if (!coordinates.length || haversineMeters(coordinates.at(-1)!, coordinate) > 1) coordinates.push(coordinate);
      }
    }
    return {
      distanceMeters,
      durationSeconds,
      coordinates,
      algorithm,
      computationMs: performance.now() - startedAt,
      startSnapMeters: start.distance,
      endSnapMeters: goal.distance,
    };
  }

  return { route, nodeCount: data.nodes.length, edgeCount: data.edges.length };
}

export function loadVictoriaRouteGraph(): Promise<VictoriaRouteGraph> {
  if (!graphPromise) {
    graphPromise = fetch(GRAPH_URL, { headers: { Accept: "application/gzip, application/octet-stream" } })
      .then(async (response) => {
        if (!response.ok || !response.body) throw new Error("The local Melbourne road graph could not be loaded.");
        if (typeof DecompressionStream === "undefined") throw new Error("This browser cannot decompress the local road graph.");
        const body = response.body.pipeThrough(new DecompressionStream("gzip"));
        const packed = await new Response(body).json() as PackedGraph;
        return buildVictoriaRouteGraph(packed);
      })
      .catch((error: unknown) => {
        graphPromise = null;
        throw error;
      });
  }
  return graphPromise;
}

export function compareGraphAlgorithms(
  graph: VictoriaRouteGraph,
  from: RouteCoordinate,
  to: RouteCoordinate,
) {
  const dijkstra = graph.route(from, to, "dijkstra");
  const astar = graph.route(from, to, "astar");
  return { dijkstra, astar };
}
