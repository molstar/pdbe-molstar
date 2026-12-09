/** Helper functions to allow visualizing Foldseek results and superposing them on the query structure */

import { exportHierarchy } from 'molstar/lib/extensions/model-export/export';
import { MinimizeRmsd } from 'molstar/lib/mol-math/linear-algebra/3d/minimize-rmsd';
import { ElementIndex, ResidueIndex, Structure } from 'molstar/lib/mol-model/structure';
import { BuiltInTrajectoryFormat } from 'molstar/lib/mol-plugin-state/formats/trajectory';
import { PDBeMolstarPlugin } from '../..';
import { getStructureUrl } from '../../helpers';
import { transform } from '../../superposition';


export interface FoldseekApiData {
    query: string,
    target: string,
    qstart: number,
    qend: number,
    tstart: number,
    tend: number,
    qaln: string,
    taln: string,
    /** Target structure source (optional when database==='pdbe') */
    tstructure?: {
        url: string,
        format: string,
        binary: boolean,
    },
    database: 'pdb' | 'afdb50',
}

/** Load target structure as defined by `apiData`
 * and superpose it on the already loaded query structure. */
export async function loadFoldseekSuperposition(viewer: PDBeMolstarPlugin, targetStructId: string, apiData: FoldseekApiData, targetColor: string = '#00ff00'): Promise<MinimizeRmsd.Result> {
    const Q_STRUCT_ID = PDBeMolstarPlugin.MAIN_STRUCTURE_ID;

    // Retrieve target entry ID and chain ID
    let tEntryId: string;
    let tAuthAsymId: string;
    if (apiData.database === 'pdb') {
        [tEntryId, tAuthAsymId] = apiData.target.split('_');
    } else if (apiData.database === 'afdb50') {
        tEntryId = apiData.target;
        tAuthAsymId = 'A';
    } else {
        throw new Error(`Unknown database: ${apiData.database}`);
    }

    // Load target structure
    let tUrl: string;
    let tFormat: BuiltInTrajectoryFormat;
    let tBinary: boolean;
    if (apiData.tstructure) {
        tUrl = apiData.tstructure.url;
        tFormat = (apiData.tstructure.format === 'cif' || apiData.tstructure.format === 'bcif') ? 'mmcif' : (apiData.tstructure.format as BuiltInTrajectoryFormat);
        tBinary = apiData.tstructure.binary;
    } else {
        if (apiData.database === 'pdb') {
            tUrl = getStructureUrl(viewer.initParams, { pdbId: tEntryId, queryType: 'atoms', queryParams: { auth_asym_id: tAuthAsymId } });
            tFormat = 'mmcif';
            tBinary = viewer.initParams.encoding === 'bcif';
        } else if (apiData.database === 'afdb50') {
            throw new Error("tstructure must be provided when database==='afdb50'");
        } else {
            throw new Error(`Unknown database: ${apiData.database}`);
        }
    }
    await viewer.load({ url: tUrl, format: tFormat, isBinary: tBinary, id: targetStructId }, false);

    // Retrieve structure data
    const qStructure = viewer.getStructure(Q_STRUCT_ID)?.cell.obj?.data;
    const tStructure = viewer.getStructure(targetStructId)?.cell.obj?.data;
    if (!qStructure) throw new Error('Query structure not loaded');
    if (!tStructure) throw new Error('Target structure not loaded');

    // Decipher Foldseek alignment and produce transformation matrix
    const superposition = computeSuperposition(apiData, { structure: qStructure, auth_asym_id: 'A' }, { structure: tStructure, auth_asym_id: tAuthAsymId });

    // Transform, color, focus
    await transform(viewer.plugin, viewer.getStructure(targetStructId)!.cell, superposition.bTransform);
    await viewer.visual.select({ data: [{ color: targetColor }], structureId: targetStructId }); // color target
    await viewer.visual.reset({ camera: true });
    return superposition;
}

/** Decipher Foldseek alignment and produce transformation matrix */
export function computeSuperposition(apiData: FoldseekApiData, reference: { structure: Structure, auth_asym_id: string }, mobile: { structure: Structure, auth_asym_id: string }): MinimizeRmsd.Result {
    const [qMatchedIndicesInChain, tMatchedIndicesInChain] = getMatchedResidues(apiData.qstart - 1, apiData.qaln, apiData.tstart - 1, apiData.taln); // subtracting 1 to get 0-based indices
    const qLabelAsymId = auth_asym_id_to_label_asym_id(reference.structure, reference.auth_asym_id);
    const tLabelAsymId = auth_asym_id_to_label_asym_id(mobile.structure, mobile.auth_asym_id);
    const [qCoords, tCoords] = discardMissingLocations(
        getCoordsForResiduesInChain(reference.structure, qMatchedIndicesInChain, qLabelAsymId),
        getCoordsForResiduesInChain(mobile.structure, tMatchedIndicesInChain, tLabelAsymId),
    );
    return MinimizeRmsd.compute({ a: qCoords, b: tCoords });
}

function getMatchedResidues(qstart: number, qaln: string, tstart: number, taln: string) {
    if (qaln.length !== taln.length) {
        throw new Error('Length of qaln and taln must be the same');
    }
    const n = qaln.length;
    let q = qstart;
    let t = tstart;
    const qResis = [];
    const tResis = [];
    for (let i = 0; i < n; i++) {
        if (qaln[i] === '-') {
            // gap in query
            t++;
        } else if (taln[i] === '-') {
            // gap in target
            q++;
        } else {
            // match
            qResis.push(q);
            tResis.push(t);
            t++;
            q++;
        }
    }
    return [qResis, tResis];
}

function getCoordsForResiduesInChain(structure: Structure, residueIndicesInChain: number[], label_asym_id: string) {
    const resRangeForChain = residueIndexRangeForChain(structure, label_asym_id);
    const residueIndices = residueIndicesInChain.map(i => resRangeForChain.start + i as ResidueIndex);
    if (residueIndices[residueIndices.length - 1] >= resRangeForChain.end) throw new Error('Residues out of range');
    const coords = getCACoordsForResidues(structure, residueIndices);
    return coords;
}

function residueIndexRangeForChain(struct: Structure, label_asym_id: string): { start: ResidueIndex, end: ResidueIndex } {
    const h = struct.model.atomicHierarchy;
    const iChain = Array.from(h.chains.label_asym_id.toArray()).indexOf(label_asym_id);
    const fromAtom = h.chainAtomSegments.offsets[iChain];
    const toAtom = h.chainAtomSegments.offsets[iChain + 1];
    const fromResidue = h.residueAtomSegments.index[fromAtom];
    const toResidue = h.residueAtomSegments.index[toAtom - 1] + 1 as ResidueIndex;
    return { start: fromResidue, end: toResidue };
}

function auth_asym_id_to_label_asym_id(struct: Structure, auth_asym_id: string): string {
    const entities = struct.model.entities.data;
    const nEntities = entities._rowCount;
    const chains = struct.model.atomicHierarchy.chains;
    const nChains = chains._rowCount;
    const polymerEntityIds = new Set<string>();
    for (let i = 0; i < nEntities; i++) {
        if (entities.type.value(i) === 'polymer') {
            polymerEntityIds.add(entities.id.value(i));
        }
    }
    for (let i = 0; i < nChains; i++) {
        if (chains.auth_asym_id.value(i) === auth_asym_id && polymerEntityIds.has(chains.label_entity_id.value(i))) {
            return chains.label_asym_id.value(i);
        }
    }
    throw new Error(`There is no polymer chain with auth_asym_id ${auth_asym_id}.`);
}

function getCACoordsForResidues(struct: Structure, residueIndices: ResidueIndex[]): MinimizeRmsd.Positions {
    const hier = struct.model.atomicHierarchy;
    const conf = struct.model.atomicConformation;
    const n = residueIndices.length;
    const coords = MinimizeRmsd.Positions.empty(n);
    for (let i = 0; i < n; i++) {
        const iRes = residueIndices[i];
        const fromAtom = hier.residueAtomSegments.offsets[iRes];
        const toAtom = hier.residueAtomSegments.offsets[iRes + 1];
        let theAtom: ElementIndex = -1 as ElementIndex;
        for (let iAtom = fromAtom; iAtom < toAtom; iAtom++) {
            const atomName = hier.atoms.label_atom_id.value(iAtom);
            if (atomName === 'CA') {
                theAtom = iAtom;
                break;
            }
        }
        if (theAtom >= 0) {
            coords.x[i] = conf.x[theAtom];
            coords.y[i] = conf.y[theAtom];
            coords.z[i] = conf.z[theAtom];
        } else {
            const label_seq_id = hier.residues.label_seq_id.value(iRes);
            console.warn(`Foldseek extension: C alpha not found for residue ${label_seq_id} in ${struct.model.entry}. Ignoring this residue.`);
            coords.x[i] = NaN;
            coords.y[i] = NaN;
            coords.z[i] = NaN;
        }
    }
    return coords;
}

/** Discard those positions in `a` and `b` where either of them contains NaN. Return original arrays if there are no NaNs. */
function discardMissingLocations(a: MinimizeRmsd.Positions, b: MinimizeRmsd.Positions): [MinimizeRmsd.Positions, MinimizeRmsd.Positions] {
    const n = a.x.length;
    if (b.x.length !== n) throw new Error('ValueError: Positions a and b must have the same length');
    const positionsOK: number[] = [];
    for (let i = 0; i < n; i++) {
        if (!isNaN(a.x[i]) && !isNaN(b.x[i])) {
            positionsOK.push(i);
        }
    }
    const nOK = positionsOK.length;
    if (nOK === n) {
        return [a, b];
    } else {
        const aOK = MinimizeRmsd.Positions.empty(nOK);
        const bOK = MinimizeRmsd.Positions.empty(nOK);
        for (let j = 0; j < nOK; j++) {
            const i = positionsOK[j];
            aOK.x[j] = a.x[i];
            aOK.y[j] = a.y[i];
            aOK.z[j] = a.z[i];
            bOK.x[j] = b.x[i];
            bOK.y[j] = b.y[i];
            bOK.z[j] = b.z[i];
        }
        return [aOK, bOK];
    }
}

/** Export currently loaded models in mmCIF (or BCIF). Pack in a ZIP if there is more then 1 model. */
export function exportModels(viewer: PDBeMolstarPlugin, format: 'cif' | 'bcif' = 'cif') {
    return exportHierarchy(viewer.plugin, { format });
}
