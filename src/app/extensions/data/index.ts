import { CIF } from 'molstar/lib/mol-io/reader/cif';
import { trajectoryFromMmCIF } from 'molstar/lib/mol-model-formats/structure/mmcif';
import { Structure, StructureSymmetry } from 'molstar/lib/mol-model/structure';
import type { PluginContext } from 'molstar/lib/mol-plugin/context';
import { Task } from 'molstar/lib/mol-task';
import { Asset } from 'molstar/lib/mol-util/assets';


/** Download, parse data, and return `Structure` object. */
export async function getStructureData(plugin: PluginContext, params: { url: string, format: 'cif' | 'bcif', modelIndex?: number, assemblyId?: string, disposeAsset?: boolean }): Promise<Structure> {
    const { url, format, assemblyId, modelIndex, disposeAsset } = params;

    const task = Task.create('Get Structure', async ctx => {
        const asset = Asset.getUrlAsset(plugin.managers.asset, url);
        const data = await plugin.managers.asset.resolve(asset, format === 'bcif' ? 'binary' : 'string').runInContext(ctx);
        try {
            const parsed = await CIF.parse(data.data).runInContext(ctx);
            if (parsed.isError) throw parsed;

            const trajectory = await trajectoryFromMmCIF(parsed.result.blocks[0], parsed.result).runInContext(ctx);
            const model = await Task.resolveInContext(trajectory.getFrameAtIndex(modelIndex ?? 0), ctx);
            const structure = Structure.ofModel(model);
            if (assemblyId === undefined) {
                return structure;
            } else {
                return await StructureSymmetry.buildAssembly(structure, assemblyId).runInContext(ctx);
            }
        } finally {
            if (disposeAsset) {
                data.dispose();
            }
        }
    });
    return await plugin.runTask(task);
}
