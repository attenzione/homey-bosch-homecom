"""Summarize a python-matter-server node dump: endpoints, device types, clusters, attributes."""
import json
import sys
from collections import defaultdict

CLUSTERS = {
    0x0003: "Identify", 0x0004: "Groups", 0x0006: "OnOff", 0x0008: "LevelControl",
    0x001D: "Descriptor", 0x001E: "Binding", 0x001F: "AccessControl", 0x0028: "BasicInformation",
    0x0029: "OtaSoftwareUpdateProvider", 0x002A: "OtaSoftwareUpdateRequestor",
    0x002B: "LocalizationConfiguration", 0x002C: "TimeFormatLocalization", 0x002D: "UnitLocalization",
    0x0030: "GeneralCommissioning", 0x0031: "NetworkCommissioning", 0x0032: "DiagnosticLogs",
    0x0033: "GeneralDiagnostics", 0x0034: "SoftwareDiagnostics", 0x0035: "ThreadNetworkDiagnostics",
    0x0036: "WiFiNetworkDiagnostics", 0x0037: "EthernetNetworkDiagnostics", 0x0038: "TimeSynchronization",
    0x003C: "AdministratorCommissioning", 0x003E: "OperationalCredentials", 0x003F: "GroupKeyManagement",
    0x0040: "FixedLabel", 0x0041: "UserLabel", 0x0046: "IcdManagement",
    0x0050: "ModeSelect", 0x005B: "AirQuality", 0x0062: "ScenesManagement",
    0x0071: "HepaFilterMonitoring", 0x0072: "ActivatedCarbonFilterMonitoring",
    0x0202: "FanControl", 0x0204: "ThermostatUserInterfaceConfiguration",
    0x0402: "TemperatureMeasurement", 0x0405: "RelativeHumidityMeasurement",
    0x040C: "CarbonMonoxideConcentration", 0x040D: "CarbonDioxideConcentration",
    0x0413: "NitrogenDioxideConcentration", 0x0415: "OzoneConcentration",
    0x042A: "Pm25Concentration", 0x042B: "FormaldehydeConcentration", 0x042C: "Pm1Concentration",
    0x042D: "Pm10Concentration", 0x042E: "TvocConcentration", 0x042F: "RadonConcentration",
}
DEVICE_TYPES = {
    0x0016: "RootNode", 0x0011: "PowerSource", 0x002B: "Fan", 0x002C: "AirQualitySensor",
    0x002D: "AirPurifier", 0x0302: "TemperatureSensor", 0x0307: "HumiditySensor",
    0x0100: "OnOffLight", 0x0101: "DimmableLight", 0x010A: "OnOffPlugInUnit", 0x0103: "OnOffLightSwitch",
    0x000F: "GenericSwitch", 0x0013: "BridgedNode", 0x000E: "Aggregator",
}
GLOBAL = {0xFFF8: "GeneratedCmds", 0xFFF9: "AcceptedCmds", 0xFFFA: "EventList",
          0xFFFB: "AttributeList", 0xFFFC: "FeatureMap", 0xFFFD: "ClusterRevision"}
SKIP_DETAIL = {0x001F, 0x0030, 0x0031, 0x0033, 0x0034, 0x0036, 0x003C, 0x003E, 0x003F,
               0x002A, 0x002B, 0x002C, 0x002D, 0x0038, 0x0046}


def is_vendor(c: int) -> bool:
    return c >= 0xFC00 and (c & 0xFFFF) >= 0xFC00 or c > 0xFFFF


def main(path: str) -> None:
    m = json.load(open(path))
    node = m.get("result", m)
    attrs = node["attributes"]
    tree: dict[int, dict[int, dict[int, object]]] = defaultdict(lambda: defaultdict(dict))
    for k, v in attrs.items():
        ep, cl, at = (int(x) for x in k.split("/"))
        tree[ep][cl][at] = v
    print(f"node {node['node_id']}  available={node.get('available')}  "
          f"is_bridge={node.get('is_bridge')}  attrs={len(attrs)}")
    bi = tree[0].get(0x0028, {})
    for at, name in [(1, "VendorName"), (2, "VendorID"), (3, "ProductName"), (4, "ProductID"),
                     (5, "NodeLabel"), (8, "HardwareVersionString"), (10, "SoftwareVersionString"),
                     (15, "SerialNumber"), (20, "UniqueID"), (19, "CapabilityMinima"),
                     (21, "ProductAppearance"), (22, "SpecificationVersion")]:
        if at in bi:
            print(f"  Basic.{name} = {bi[at]}")
    for ep in sorted(tree):
        desc = tree[ep].get(0x001D, {})
        dts = [f"{DEVICE_TYPES.get(d.get('0', d.get('deviceType')), hex(d.get('0', d.get('deviceType', 0))))}"
               f" r{d.get('1', d.get('revision'))}" for d in desc.get(0, [])]
        print(f"\n=== endpoint {ep}: {', '.join(dts)}  parts={desc.get(3)}  "
              f"server={[hex(c) for c in desc.get(1, [])]}  client={[hex(c) for c in desc.get(2, [])]}")
        for cl in sorted(tree[ep]):
            name = CLUSTERS.get(cl, "VENDOR" if is_vendor(cl) else "?")
            a = tree[ep][cl]
            g = {GLOBAL[k]: a[k] for k in GLOBAL if k in a}
            print(f"  -- {hex(cl)} {name}  rev={g.get('ClusterRevision')} feat={g.get('FeatureMap')} "
                  f"accepted_cmds={g.get('AcceptedCmds')} generated_cmds={g.get('GeneratedCmds')}")
            if cl in SKIP_DETAIL and ep == 0:
                continue
            for at in sorted(a):
                if at in GLOBAL:
                    continue
                val = json.dumps(a[at])
                print(f"       {ep}/{cl}/{at} ({hex(at)}) = {val[:200]}")
            listed = set(g.get("AttributeList") or []) - set(GLOBAL) - set(a)
            if listed:
                print(f"       (in AttributeList but not read: {sorted(listed)})")


main(sys.argv[1])
