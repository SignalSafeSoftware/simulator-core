interface AuditPackage {
    name: string;
    version: string;
    resolved?: string;
    integrity?: string;
    dependencies?: Record<string, string>;
}
interface AuditManifest {
    name: string;
    version: string;
    private: boolean;
    dependencies: Record<string, string>;
}
export function createAuditLock(source: string): {
    manifest: AuditManifest;
    lock: {
        name: string;
        version: string;
        lockfileVersion: number;
        packages: Record<string, AuditPackage>;
    };
};
export function auditDependencies(npmCli?: string): number;
