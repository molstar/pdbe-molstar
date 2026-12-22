

import { Loci } from 'molstar/lib/mol-model/loci';
import { Structure, StructureElement } from 'molstar/lib/mol-model/structure';
import { InteractivityManager } from 'molstar/lib/mol-plugin-state/manager/interactivity';
import { PluginBehavior } from 'molstar/lib/mol-plugin/behavior';
import type { PluginContext } from 'molstar/lib/mol-plugin/context';
import { StateTransformer } from 'molstar/lib/mol-state/transformer';
import { MarkerAction } from 'molstar/lib/mol-util/marker-action';
import { ParamDefinition as PD } from 'molstar/lib/mol-util/param-definition';
import { addOrUpdatePluginBehavior, removePluginBehavior } from '../../helpers';

/** PluginBehavior that highlights inter-chain interactions of the currently hovered selection,
 * i.e. highlights atoms/residues/chains (depending on current granularity) within `radius`
 * of the currently highlighted selection but belonging to a different chain.
 *
 * Programmatic highlights (via `PluginContext.managers.interactivity.lociHighlights` or
 * `PDBeMolstarPlugin.visual.highlight`) do not trigger this. */
export namespace InterfaceInteractionsHighlight {
    export const Params = {
        /** Radius in Angstroms, used to judge whether two atoms are interacting. */
        radius: PD.Numeric(5, { min: 0 }),
    };
    export type Params = typeof Params;
    export type Props = PD.Values<Params>;

    /** PluginBehavior that highlights inter-chain interactions with the currently highlighted selection, i.e. highlights atoms/residues/chains (depending on current granularity) within `radius` of the currently highlighted selection but belonging to a different chain. */
    export const Behavior: StateTransformer<any, any, Props> = PluginBehavior.create<Props>({
        name: 'interface-interaction-highlight',
        category: 'interaction',
        display: {
            name: 'Interface Interactions Highlight',
            description: 'Highlights inter-chain interactions with the currently highlighted selection, i.e. highlights atoms/residues/chains (depending on current granularity) within `radius` of the currently highlighted selection but belonging to a different chain..',
        },
        ctor: class extends PluginBehavior.Handler<Props> {
            private previous: StructureElement.Loci[] = [];

            private clearPrevious(retain: StructureElement.Loci[] = []) {
                for (const loci of this.previous) {
                    const retained = retain.find(l => l.structure === loci.structure);
                    const toClear = retained ? StructureElement.Loci.subtract(loci, retained) : loci;
                    this.ctx.canvas3d?.mark({ loci: toClear }, MarkerAction.RemoveHighlight);
                }
                this.previous = [];
            }

            register() {
                // Listen to hover events instead of registering a lociHighlights provider so that
                // programmatic highlights do not trigger interaction highlighting. Mark the derived
                // loci directly on the canvas to avoid creating tooltips for interacting residues.
                this.subscribeObservable(this.ctx.behaviors.interaction.hover, ({ current }) => {
                    if (!StructureElement.Loci.is(current.loci)) {
                        this.clearPrevious();
                        return;
                    }
                    this.clearPrevious(getGranularizedLociInAllStructures(this.ctx, current.loci));

                    this.previous = getInteractingLociInAllStructures(this.ctx, current.loci, this.params.radius);
                    for (const loci of this.previous) {
                        this.ctx.canvas3d?.mark({ loci }, MarkerAction.Highlight);
                    }
                });
            }
            update(p: Props) {
                let updated = false;
                if (this.params.radius !== p.radius) {
                    this.params.radius = p.radius;
                    updated = true;
                }
                return updated;
            }
            unregister() {
                this.clearPrevious();
            }
        },
        params: () => Params,
    });

    export function addOrUpdateBehavior(plugin: PluginContext, props?: Props): Promise<void> {
        return addOrUpdatePluginBehavior(plugin, Behavior, props);
    }

    export function removeBehavior(plugin: PluginContext) {
        return removePluginBehavior(plugin, Behavior);
    }
}

/** Remap `sourceLoci` to all equivalent structures and apply the current picking granularity. */
function getGranularizedLociInAllStructures(plugin: PluginContext, sourceLoci: StructureElement.Loci): StructureElement.Loci[] {
    const granularity = plugin.managers.interactivity.state.props.granularity;
    return getEquivalentStructures(sourceLoci.structure.root, plugin).map(struct => {
        const granularized = Loci.applyGranularity(StructureElement.Loci.remap(sourceLoci, struct), granularity);
        if (!StructureElement.Loci.is(granularized)) throw new Error(`AssertionError: Loci.applyGranularity returned different kind of loci: ${granularized.kind}`);
        return granularized;
    });
}

/** Get loci with all residues which are within `radius` from `sourceLoci` but belong to a different chain, in all structures in `plugin` which are equivalent to the structure of `sourceLoci`. */
function getInteractingLociInAllStructures(plugin: PluginContext, sourceLoci: StructureElement.Loci, radius: number): StructureElement.Loci[] {
    const granularity = plugin.managers.interactivity.state.props.granularity;
    const equivStructs = getEquivalentStructures(sourceLoci.structure.root, plugin);
    return equivStructs.map(struct => getInteractingLoci(StructureElement.Loci.remap(sourceLoci, struct), radius, granularity));
}

/** Get all structures loaded in `plugin` which are equivalent to `struct`, i.e. they are the same assembly created from the same model. */
function getEquivalentStructures(struct: Structure, plugin: PluginContext): Structure[] {
    return plugin.managers.structure.hierarchy.current.structures
        .map(s => s.cell.obj?.data)
        .filter(s => s !== undefined)
        .filter(s => s.model.id === struct.model.id && s.hashCode === struct.hashCode);
}

/** Get loci with all residues which are within `radius` from `loci` but belong to a different chain */
function getInteractingLoci(loci: StructureElement.Loci, radius: number, granularity?: InteractivityManager.Props['granularity']): StructureElement.Loci {
    let extended = StructureElement.Loci.extendToRadius(loci, radius);
    if (granularity) {
        const granularized = Loci.applyGranularity(extended, granularity);
        if (!StructureElement.Loci.is(granularized)) throw new Error(`AssertionError: Loci.applyGranularity returned different kinf of loci: ${granularized.kind}`);
        extended = granularized;
    }
    return StructureElement.Loci.subtract(extended, StructureElement.Loci.extendToWholeChains(loci));
}
