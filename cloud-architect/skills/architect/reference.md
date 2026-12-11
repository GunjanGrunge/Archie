# Architect skill reference

## Skeleton file

`diagrams/<slug>/fragments/skeleton.json` is raw JSON (no code fence in the file). `groups` is required: each entry has exactly `id`, `label`, `provider` (`azure`, `aws`, `gcp`, `onprem` or `generic`), `kind` and `children` (IDs of skeleton groups nested directly inside). `knownNodes` are `{id, label}` entries for nodes the specialists must create; the prefix says who: `net-` network-topology, `sec-` identity-security, `app-` compute-data. Use IDs such as `tenant`, `mg-<name>`, `sub-<name>`, `vnet-<name>` for Azure; `org-root`, `ou-<name>`, `acct-<name>`, `vpc-<name>` for AWS; `org-root`, `folder-<name>`, `proj-<name>`, `vpc-<name>` for GCP; `onprem-<name>` for datacenters.

```json skeleton
{
  "groups": [
    {"id": "tenant", "label": "Tenant Root Group", "provider": "azure", "kind": "management-group", "children": ["sub-connectivity", "sub-app"]},
    {"id": "sub-connectivity", "label": "Connectivity subscription", "provider": "azure", "kind": "subscription", "children": ["vnet-hub"]},
    {"id": "vnet-hub", "label": "Hub VNet 10.0.0.0/16", "provider": "azure", "kind": "vnet", "children": []},
    {"id": "sub-app", "label": "Application subscription", "provider": "azure", "kind": "subscription", "children": ["vnet-app"]},
    {"id": "vnet-app", "label": "Application VNet 10.10.0.0/16", "provider": "azure", "kind": "vnet", "children": []},
    {"id": "onprem-dc", "label": "Contoso datacenter", "provider": "onprem", "kind": "datacenter", "children": []}
  ],
  "knownNodes": [
    {"id": "net-users", "label": "Users"},
    {"id": "net-internet", "label": "Internet"},
    {"id": "net-firewall", "label": "Azure Firewall"},
    {"id": "sec-key-vault", "label": "Key Vault"},
    {"id": "app-aks", "label": "AKS cluster"}
  ]
}
```

Keep it to shared structure (about 4 to 10 groups, a handful of known nodes). Promise a node only when the design clearly needs it: a promised node is mandatory for its owner.

## requirements.md

```
# <Title>

## Requirements
- ...

## Use cases
- ...

## Clouds
Azure (region ...), ...

## Assumptions made
- ...
```

## Composer return, example

```json
{
  "status": "needs-fixes",
  "diagram": "diagrams/contoso/diagram.json",
  "counts": {
    "beforeWiring": { "nodes": 10, "groups": 7, "edges": 6 },
    "afterWiring": { "nodes": 10, "groups": 7, "edges": 8 }
  },
  "warnings": [],
  "notes": ["Wiring edges added: wire-e-firewall-aks, wire-e-aks-identity."],
  "problems": [
    {
      "agent": "network-topology",
      "problem": "no component serves use case An employee opens the order application (needs a web entry point in front of the cluster)",
      "fix": "add a web entry point (application gateway) with id net-app-gateway between net-firewall and the cluster"
    }
  ],
  "unservedUseCases": [
    { "useCase": "An employee opens the order application", "missing": "a web entry point (application gateway) in front of the cluster" }
  ]
}
```

To send an agent back (a `Fix needed:` block), give it the same input as before plus:

```
Fix needed: <problem>. How: <fix>.
Your previous fragment is at OUTPUT: read it first and change only what the fix needs.
```

Keep the other fields unchanged so it rewrites its own `OUTPUT` file with stable IDs. When `fix` is for `network-topology` and adds a node, tell it which `knownNodes` the other agents rely on.
