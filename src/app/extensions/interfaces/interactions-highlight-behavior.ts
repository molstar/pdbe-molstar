

import { ComponentExpressionT } from 'molstar/lib/extensions/mvs/tree/mvs/param-types';
import { Loci } from 'molstar/lib/mol-model/loci';
import { Structure, StructureElement } from 'molstar/lib/mol-model/structure';
import { InteractivityManager } from 'molstar/lib/mol-plugin-state/manager/interactivity';
import { PluginBehavior } from 'molstar/lib/mol-plugin/behavior';
import type { PluginContext } from 'molstar/lib/mol-plugin/context';
import { StateTransformer } from 'molstar/lib/mol-state/transformer';
import { MarkerAction } from 'molstar/lib/mol-util/marker-action';
import { ParamDefinition as PD } from 'molstar/lib/mol-util/param-definition';
import { addOrUpdatePluginBehavior, QueryHelper, removePluginBehavior } from '../../helpers';
import { EventDetail, lociDetails } from '../../loci-details';


type InteractionProvider = (source: EventDetail) => ComponentExpressionT[];

/** PluginBehavior that highlights inter-chain interactions of the currently hovered selection,
 * If `interactionProvider` parameter is provided, it will be used to select interacting
 * atoms/residues/chains (depending on current granularity setting).
 * Otherwise, interacting atoms/residues/chains will be selected as everything within `radius`
 * of the currently hovered selection but belonging to a different chain.
 *
 * Programmatic highlights (via `PluginContext.managers.interactivity.lociHighlights` or
 * `PDBeMolstarPlugin.visual.highlight`) do not trigger this behavior. */
export namespace InterfaceInteractionsHighlight {
    export const Params = {
        /** Radius in Angstroms, used to judge whether two atoms are interacting. */
        radius: PD.Numeric(5, { min: 0 }),
        /** Custom function to select interacting residues. Overrides `radius`. */
        interactionProvider: PD.Value<InteractionProvider | undefined>(undefined),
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
            private previous: StructureElement.Loci[] | undefined = undefined;

            /** Remove loci previously highlighted by this function and highlight loci `toHighlight`. */
            private highlight(toHighlight: StructureElement.Loci[] | undefined): void {
                // Remove any previous highlights
                if (this.previous) {
                    for (const loci of this.previous) {
                        this.ctx.canvas3d?.mark({ loci }, MarkerAction.RemoveHighlight);
                    }
                    this.previous = undefined;
                }
                // Apply new highlights
                if (toHighlight) {
                    for (const loci of toHighlight) {
                        this.ctx.canvas3d?.mark({ loci }, MarkerAction.Highlight);
                    }
                    this.previous = toHighlight;
                }
            }

            register() {
                // Listen to hover events instead of registering a lociHighlights provider so that
                // programmatic highlights do not trigger interaction highlighting. Mark the derived
                // loci directly on the canvas to avoid creating tooltips for interacting residues.
                this.subscribeObservable(this.ctx.behaviors.interaction.hover, ({ current }) => {
                    if (!StructureElement.Loci.is(current.loci)) {
                        return this.highlight(undefined);
                    }

                    const sourceLoci = applyGranularity(StructureElement.Loci.remap(current.loci, current.loci.structure.root), this.ctx.managers.interactivity.state.props.granularity);
                    const interactionLoci = this.params.interactionProvider ?
                        getInteractingLociByProviderInAllStructures(this.ctx, sourceLoci, this.params.interactionProvider)
                        : getInteractingLociByRadiusInAllStructures(this.ctx, sourceLoci, this.params.radius);
                    const toHighlight = [sourceLoci, ...interactionLoci];
                    return this.highlight(toHighlight);
                });
            }
            update(p: Props) {
                let updated = false;
                if (this.params.radius !== p.radius) {
                    this.params.radius = p.radius;
                    updated = true;
                }
                if (this.params.interactionProvider !== p.interactionProvider) {
                    this.params.interactionProvider = p.interactionProvider;
                    updated = true;
                }
                return updated;
            }
            unregister() {
                this.highlight(undefined);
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

/** Get loci with all residues defined by applying `interactionProvider` to `sourceLoci`, in all structures in `plugin` which are equivalent to the structure of `sourceLoci`. */
function getInteractingLociByProviderInAllStructures(plugin: PluginContext, sourceLoci: StructureElement.Loci, interactionProvider: InteractionProvider): StructureElement.Loci[] {
    const granularity = plugin.managers.interactivity.state.props.granularity;
    const sourceDetail = lociDetails(sourceLoci);
    if (!sourceDetail) return [];
    const interactionSelector = interactionProvider(sourceDetail);
    const interactionLoci = applyGranularity(QueryHelper.getInteractivityLoci(interactionSelector, sourceLoci.structure.root), granularity);
    const equivStructs = getEquivalentStructures(sourceLoci.structure.root, plugin);
    return equivStructs.map(struct => StructureElement.Loci.remap(interactionLoci, struct));
}

/** Get loci with all residues which are within `radius` from `sourceLoci` but belong to a different chain, in all structures in `plugin` which are equivalent to the structure of `sourceLoci`. */
function getInteractingLociByRadiusInAllStructures(plugin: PluginContext, sourceLoci: StructureElement.Loci, radius: number): StructureElement.Loci[] {
    const granularity = plugin.managers.interactivity.state.props.granularity;
    const equivStructs = getEquivalentStructures(sourceLoci.structure.root, plugin);
    return equivStructs.map(struct => getInteractingLociByRadius(StructureElement.Loci.remap(sourceLoci, struct), radius, granularity));
}

/** Get all structures loaded in `plugin` which are equivalent to `struct`, i.e. they are the same assembly created from the same model. */
function getEquivalentStructures(struct: Structure, plugin: PluginContext): Structure[] {
    return plugin.managers.structure.hierarchy.current.structures
        .map(s => s.cell.obj?.data)
        .filter(s => s !== undefined)
        .filter(s => s.model.id === struct.model.id && s.hashCode === struct.hashCode);
}

/** Get loci with all residues which are within `radius` from `loci` but belong to a different chain */
function getInteractingLociByRadius(loci: StructureElement.Loci, radius: number, granularity: InteractivityManager.Props['granularity'] | undefined): StructureElement.Loci {
    const extended = applyGranularity(StructureElement.Loci.extendToRadius(loci, radius), granularity);
    return StructureElement.Loci.subtract(extended, StructureElement.Loci.extendToWholeChains(loci));
}

function applyGranularity(loci: StructureElement.Loci, granularity: InteractivityManager.Props['granularity'] | undefined): StructureElement.Loci {
    if (!granularity) return loci;

    const granularized = Loci.applyGranularity(loci, granularity);
    if (!StructureElement.Loci.is(granularized)) throw new Error(`AssertionError: Loci.applyGranularity returned different kinf of loci: ${granularized.kind}`);
    return granularized;
}
