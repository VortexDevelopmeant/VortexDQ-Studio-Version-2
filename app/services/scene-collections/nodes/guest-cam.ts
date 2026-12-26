import { Node } from './node';

/**
 * Collections made before guests joined by link contain this node. It is still registered so they
 * load, but it holds nothing that is used anymore.
 */
export class GuestCamNode extends Node<{}, {}> {
  schemaVersion = 1;

  async save() {
    this.data = {};
  }

  async load() {}
}
