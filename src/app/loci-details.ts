import { ComponentExpressionT } from 'molstar/lib/extensions/mvs/tree/mvs/param-types';
import { OrderedSet } from 'molstar/lib/mol-data/int';
import { SIFTSMapping as BestDatabaseSequenceMappingProp } from 'molstar/lib/mol-model-props/sequence/sifts-mapping';
import { Loci } from 'molstar/lib/mol-model/loci';
import { Bond, StructureProperties as Props, StructureElement, Unit } from 'molstar/lib/mol-model/structure';
import { assertUnreachable } from 'molstar/lib/mol-util/type-helpers';


export interface EventDetail {
    /** Entry identifier, such as PDB ID (e.g. 1TQN) */
    entry_id?: string,
    /** Model number, numbered from 1 */
    model?: number,

    /** Only from structure-loci */
    models?: string[],
    /** `label_entity_id` */
    entity_id?: string,
    label_asym_id?: string,
    auth_asym_id?: string,
    /** Instance ID (new, e.g. ASM-1) */
    instance_id?: string,
    /** Instance name (old, e.g. ASM_1). Not recommended, use `instance_id` instead. */
    instance?: string,
    /** UniProt accession */
    unp_accession?: string,
    /** UniProt residue number */
    unp_seq_id?: number,
    /** `label_seq_id` */
    seq_id?: number,
    auth_seq_id?: number,
    /** `pdbx_PDB_ins_code` */
    ins_code?: string,
    /** `label_comp_id` */
    comp_id?: string,
    /** List of `label_atom_id` */
    atom_id?: string[],
    /** `label_alt_id` */
    alt_id?: string,
    micro_het_comp_ids?: string[],
    /** Only for coarse models */
    asym_id?: string,
    /** Only for coarse models */
    seq_id_begin?: number,
    /** Only for coarse models */
    seq_id_end?: number,
    // button?: number,
    // modifiers?: any,
}
// _TODO: add standard field names

type LabelGranularity = 'element' | 'conformation' | 'residue' | 'chain' | 'structure';

export function lociDetails(loci: Loci): EventDetail | undefined {
    switch (loci.kind) {
        case 'empty-loci':
            return undefined;
        case 'structure-loci':
            return { models: loci.structure.models.map(m => m.entry).filter(l => !!l) };
        case 'element-loci':
            return structureElementDetail(loci);
        case 'bond-loci': {
            const bond = loci.bonds[0];
            return bond ? bondLabel(bond, 'element') : {};
        }
        default:
            return undefined;
    }
}

function structureElementDetail(loci: StructureElement.Loci): EventDetail | undefined {
    const stats = StructureElement.Stats.ofLoci(loci);
    const { chainCount, residueCount, elementCount } = stats;

    if (elementCount === 1 && residueCount === 0 && chainCount === 0) {
        return getElementDetails(stats.firstElementLoc, 'element');
    } else if (elementCount === 0 && residueCount === 1 && chainCount === 0) {
        return getElementDetails(stats.firstResidueLoc, 'residue');
    } else if (elementCount === 0 && residueCount === 0 && loci.elements.length === 1) { // `chainCount` is not reliable (selecting the single chain in a single-chain structure gives chainCount=0 structureCount=1), checking number of units instead
        return getElementDetails(StructureElement.Loci.getFirstLocation(loci)!, 'chain');
    } else {
        return undefined;
    }
}

function getElementDetails(location: StructureElement.Location, granularity: LabelGranularity): EventDetail {
    const basicDetails: Partial<EventDetail> = {};

    let entry = location.unit.model.entry;
    if (entry.length > 30) entry = entry.substring(0, 27) + '\u2026'; // ellipsis
    basicDetails['entry_id'] = entry; // entry
    if (granularity !== 'structure') {
        basicDetails['model'] = location.unit.model.modelNum; // model
        basicDetails['instance'] = location.unit.conformation.operator.name; // instance name (old, e.g. ASM_1)
        basicDetails['instance_id'] = location.unit.conformation.operator.instanceId; // instance ID (new, e.g. ASM-1)
    }

    let elementDetails: Partial<EventDetail>;
    if (Unit.isAtomic(location.unit)) {
        elementDetails = atomicElementDetails(location as StructureElement.Location<Unit.Atomic>, granularity);
    } else if (Unit.isCoarse(location.unit)) {
        elementDetails = coarseElementDetails(location as StructureElement.Location<Unit.Spheres | Unit.Gaussians>, granularity);
    } else {
        elementDetails = {};
    }

    return { ...basicDetails, ...elementDetails };
}

function atomicElementDetails(location: StructureElement.Location<Unit.Atomic>, granularity: LabelGranularity): EventDetail {
    const selectAtom = granularity === 'element';
    const selectResidue = granularity === 'element' || granularity === 'residue';
    const selectChain = granularity === 'element' || granularity === 'residue' || granularity === 'chain';

    const elementDetails: EventDetail = {
        entity_id: selectChain ? Props.chain.label_entity_id(location) : undefined,
        label_asym_id: selectChain ? Props.chain.label_asym_id(location) : undefined,
        auth_asym_id: selectChain ? Props.chain.auth_asym_id(location) : undefined,
        unp_accession: undefined,
        unp_seq_id: undefined,
        seq_id: selectResidue ? Props.residue.label_seq_id(location) : undefined,
        auth_seq_id: selectResidue ? Props.residue.auth_seq_id(location) : undefined,
        ins_code: selectResidue ? Props.residue.pdbx_PDB_ins_code(location) : undefined,
        comp_id: selectAtom ? Props.atom.label_comp_id(location) : selectResidue ? Props.residue.label_comp_id(location) : undefined,
        atom_id: selectAtom ? [Props.atom.label_atom_id(location)] : undefined,
        alt_id: selectAtom ? Props.atom.label_alt_id(location) : undefined,
    };

    const unpLabel = BestDatabaseSequenceMappingProp.getLabel(location);

    if (unpLabel && selectResidue) {
        const unpLabelDetails = unpLabel.split(' ');
        if (unpLabelDetails[0] === 'UNP') {
            elementDetails.unp_accession = unpLabelDetails[1];
            elementDetails.unp_seq_id = +unpLabelDetails[2];
        }
    }

    const microHetCompIds = Props.residue.microheterogeneityCompIds(location);
    elementDetails['micro_het_comp_ids'] = granularity === 'residue' && microHetCompIds.length > 1 ?
        microHetCompIds : [elementDetails['comp_id']] as any;

    return elementDetails;
}

function coarseElementDetails(location: StructureElement.Location<Unit.Spheres | Unit.Gaussians>, granularity: LabelGranularity): EventDetail {
    const elementDetails: EventDetail = {
        asym_id: Props.coarse.asym_id(location),
        seq_id_begin: Props.coarse.seq_id_begin(location),
        seq_id_end: Props.coarse.seq_id_end(location),
    };

    if (granularity === 'residue') {
        if (elementDetails.seq_id_begin === elementDetails.seq_id_end) {
            const entityIndex = Props.coarse.entityKey(location);
            const seq = location.unit.model.sequence.byEntityKey[entityIndex];
            elementDetails['comp_id'] = seq.sequence.compId.value(elementDetails.seq_id_begin! - 1); // 1-indexed
        }
    }

    return elementDetails;
}

export function bondLabel(bond: Bond.Location, granularity: LabelGranularity): any {
    return _bundleLabel({
        loci: [
            StructureElement.Loci(bond.aStructure, [{ unit: bond.aUnit, indices: OrderedSet.ofSingleton(bond.aIndex) }]),
            StructureElement.Loci(bond.bStructure, [{ unit: bond.bUnit, indices: OrderedSet.ofSingleton(bond.bIndex) }]),
        ],
    }, granularity);
}

export function _bundleLabel(bundle: Loci.Bundle<number>, granularity: LabelGranularity) {
    let isSingleElements = true;
    for (const l of bundle.loci) {
        if (!StructureElement.Loci.is(l) || StructureElement.Loci.size(l) !== 1) {
            isSingleElements = false;
            break;
        }
    }
    if (isSingleElements) {
        const locations = (bundle.loci as StructureElement.Loci[]).map(l => {
            const { unit, indices } = l.elements[0];
            return StructureElement.Location.create(l.structure, unit, unit.elements[OrderedSet.start(indices)]);
        });
        const elementDetailsArr: EventDetail[] = locations.map(l => getElementDetails(l, granularity));
        const atomIds: any = [elementDetailsArr[0].atom_id![0], elementDetailsArr[1].atom_id![0]];
        const elementDetails: EventDetail = elementDetailsArr[0];
        elementDetails['atom_id'] = atomIds;
        return elementDetails;
    } else {
        const elementDetails = bundle.loci.map(l => lociDetails(l));
        return elementDetails;
    }
}


function mvsComponentExpressionFromLocation(location: StructureElement.Location<Unit.Atomic>, granularity: LabelGranularity): ComponentExpressionT {
    const out: ComponentExpressionT = {};
    if (granularity === 'structure') return out;

    out.instance_id = Props.unit.instance_id(location);
    if (granularity === 'conformation') return out;

    out.label_entity_id = Props.chain.label_entity_id(location);
    out.label_asym_id = Props.chain.label_asym_id(location);
    out.auth_asym_id = Props.chain.auth_asym_id(location);
    if (granularity === 'chain') return out;

    out.label_seq_id = Props.residue.label_seq_id(location);
    out.auth_seq_id = Props.residue.auth_seq_id(location);
    out.pdbx_PDB_ins_code = Props.residue.pdbx_PDB_ins_code(location);
    out.label_comp_id = Props.residue.label_comp_id(location);
    out.auth_comp_id = Props.residue.auth_comp_id(location);
    out.residue_index = Props.residue.residueSourceIndex(location);
    if (granularity === 'residue') return out;

    out.label_comp_id = Props.atom.label_comp_id(location); // overwrite Props.residue.label_comp_id
    out.auth_comp_id = Props.atom.auth_comp_id(location); // overwrite Props.residue.auth_comp_id
    out.label_atom_id = Props.atom.label_atom_id(location);
    out.auth_atom_id = Props.atom.auth_atom_id(location);
    out.type_symbol = Props.atom.type_symbol(location);
    out.atom_id = Props.atom.id(location);
    out.atom_index = Props.atom.sourceIndex(location);
    if (granularity === 'element') return out;

    assertUnreachable(granularity);
}
