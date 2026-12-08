import { INodeParams, INodeCredential } from '../src/Interface'

class SitelasApi implements INodeCredential {
    label: string
    name: string
    version: number
    description: string
    inputs: INodeParams[]

    constructor() {
        this.label = 'Sitelas API'
        this.name = 'sitelasApi'
        this.version = 1.0
        this.description =
            'Create an API key at <a target="_blank" href="https://sitelas.com/dashboard/settings">sitelas.com</a> → Dashboard → Account → API keys. Choose read & write permission to create sites or ask the assistant; a read-only key can list sites, templates and form submissions.'
        this.inputs = [
            {
                label: 'Sitelas API Key',
                name: 'sitelasApiKey',
                type: 'password',
                placeholder: 'stl_pat_...'
            }
        ]
    }
}

module.exports = { credClass: SitelasApi }
