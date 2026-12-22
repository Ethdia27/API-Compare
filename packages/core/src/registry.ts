import { type ApiComparePlugin, type FormatAdapter, SpecParseError, type SpecSource } from './adapter.js';
import { type Detector, type Policy, RuleSet } from './rules.js';

/** Holds the adapters, rules and policies of all registered plugins. */
export class PluginRegistry {
  private readonly plugins: ApiComparePlugin[] = [];
  private ruleSet: RuleSet | undefined;

  /** Plugins registered later take precedence over earlier ones. */
  register(...plugins: ApiComparePlugin[]): this {
    for (const plugin of plugins) {
      if (this.plugins.some((p) => p.name === plugin.name)) {
        throw new Error(`Plugin "${plugin.name}" is already registered.`);
      }
      for (const adapter of plugin.adapters ?? []) {
        if (this.adapters.some((a) => a.id === adapter.id)) {
          throw new Error(`Plugin "${plugin.name}" redefines the format "${adapter.id}".`);
        }
      }
      this.plugins.push(plugin);
      this.ruleSet = undefined;
    }
    return this;
  }

  get names(): string[] {
    return this.plugins.map((p) => p.name);
  }

  get adapters(): FormatAdapter[] {
    return this.plugins.flatMap((p) => p.adapters ?? []);
  }

  /** Rules in order of precedence. */
  get rules(): RuleSet {
    this.ruleSet ??= new RuleSet([...this.plugins].reverse().flatMap((p) => p.rules ?? []));
    return this.ruleSet;
  }

  get detectors(): Detector[] {
    return this.plugins.flatMap((p) => p.detectors ?? []);
  }

  get policies(): Policy[] {
    return this.plugins.flatMap((p) => p.policies ?? []);
  }

  policy(name: string): Policy {
    const found = [...this.policies].reverse().find((p) => p.name === name);
    if (!found) {
      throw new Error(`Unknown policy "${name}". Available: ${this.policies.map((p) => p.name).join(', ')}.`);
    }
    return found;
  }

  adapter(id: string): FormatAdapter {
    const found = this.adapters.find((a) => a.id === id);
    if (!found)
      throw new Error(`Unknown format "${id}". Available: ${this.adapters.map((a) => a.id).join(', ')}.`);
    return found;
  }

  /** Picks the adapter that is most confident about the source. */
  detect(source: SpecSource): FormatAdapter {
    let best: { adapter: FormatAdapter; score: number } | undefined;
    for (const adapter of this.adapters) {
      let score = adapter.detect(source);
      if (score > 0 && adapter.extensions.some((e) => source.uri?.toLowerCase().endsWith(e))) score += 0.05;
      if (score > 0 && (!best || score > best.score)) best = { adapter, score };
    }
    if (!best) {
      throw new SpecParseError(
        `Could not recognise the format of ${source.uri ?? 'the document'}. ` +
          `Supported formats: ${this.adapters.map((a) => a.name).join(', ')}.`,
        [],
        source.uri,
      );
    }
    return best.adapter;
  }
}
