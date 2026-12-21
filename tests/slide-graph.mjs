export class Node {
  constructor(id, loc, tags = {}) {
    Object.assign(this, { id, loc, tags, type: 'node' });
  }
  move(loc) {
    return new Node(this.id, loc, this.tags);
  }
}
export class Way {
  constructor(id, nodes, tags = {}) {
    Object.assign(this, { id, nodes, tags, type: 'way' });
  }
  update({ nodes }) {
    return new Way(this.id, nodes, this.tags);
  }
  first() { return this.nodes[0]; }
  last() { return this.nodes.at(-1); }
  affix(id) {
    if (id === this.first()) return 'prefix';
    if (id === this.last()) return 'suffix';
  }
  isClosed() {
    return this.nodes.length > 2 && this.nodes[0] === this.nodes[this.nodes.length - 1];
  }
  geometry() {
    return this.isClosed() && this.tags.area === 'yes' ? 'area' : 'line';
  }
}
export class Graph {
  constructor(entities, relations = {}) {
    this.entities = entities;
    this.relations = relations;
  }
  entity(id) {
    return this.entities[id];
  }
  hasEntity(id) {
    return this.entities[id];
  }
  replace(entity) {
    return new Graph({ ...this.entities, [entity.id]: entity }, this.relations);
  }
  remove(entity) {
    const entities = { ...this.entities };
    delete entities[entity.id];
    return new Graph(entities, this.relations);
  }
  parentWays(node) {
    return Object.values(this.entities).filter(
      (e) => e.type === 'way' && e.nodes.includes(node.id)
    );
  }
  parentRelations(node) {
    return this.relations[node.id] || [];
  }
  childNodes(way) {
    return way.nodes.map((id) => this.entities[id]);
  }
}
