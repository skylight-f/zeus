import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { checkServerIdentity } from 'node:tls';

export const knowledgeTeamProtocol = '/astra-knowledge/v1';

export function teamError(message: string, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode, code: 'ASTRA_KNOWLEDGE_TEAM_ERROR' });
}

export function isPrivateTeamAddress(address: string): boolean {
  if (address === '127.0.0.1') return true;
  if (!isIPv4(address)) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168) || (first === 169 && second === 254) || (first === 100 && second >= 64 && second <= 127);
}

export function knowledgeTeamAddresses() {
  const addresses = new Map<string, string>();
  for (const [name, info] of Object.entries(networkInterfaces())) {
    for (const row of info ?? []) {
      if (!row.internal && row.family === 'IPv4' && isPrivateTeamAddress(row.address)) addresses.set(row.address, name);
    }
  }
  addresses.set('127.0.0.1', '本机');
  return [...addresses].map(([address, name]) => ({ address, name }));
}

export function teamTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function validTeamToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/u.test(value);
}

export async function createKnowledgeTeamIdentity(address: string) {
  await import('reflect-metadata');
  const { SubjectAlternativeNameExtension, ExtendedKeyUsageExtension, ExtendedKeyUsage, BasicConstraintsExtension, KeyUsageFlags, KeyUsagesExtension, X509CertificateGenerator } = await import('@peculiar/x509');
  const generateKeys = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const [authorityKeys, hostKeys] = await Promise.all([generateKeys(), generateKeys()]);
  const authorityName = 'CN=Astra Knowledge Team Authority';
  const validity = { notBefore: new Date(Date.now() - 5 * 60_000), notAfter: new Date(Date.now() + 3 * 365 * 86400_000), signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' } };
  const authority = await X509CertificateGenerator.createSelfSigned(
    {
      ...validity,
      name: authorityName,
      serialNumber: randomBytes(16).toString('hex'),
      keys: authorityKeys,
      extensions: [new BasicConstraintsExtension(true, 0, true), new KeyUsagesExtension(KeyUsageFlags.keyCertSign, true)],
    },
    crypto,
  );
  const leaf = await X509CertificateGenerator.create(
    {
      ...validity,
      issuer: authorityName,
      subject: 'CN=Astra Knowledge Team',
      serialNumber: randomBytes(16).toString('hex'),
      publicKey: hostKeys.publicKey,
      signingKey: authorityKeys.privateKey,
      extensions: [
        new BasicConstraintsExtension(false, undefined, true),
        new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
        new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
        new SubjectAlternativeNameExtension([{ type: 'ip', value: address }]),
      ],
    },
    crypto,
  );
  const privateKey = Buffer.from(await crypto.subtle.exportKey('pkcs8', hostKeys.privateKey))
    .toString('base64')
    .match(/.{1,64}/gu)
    ?.join('\n');
  return { certificate: `${leaf.toString('pem')}\n${authority.toString('pem')}`, key: `-----BEGIN PRIVATE KEY-----\n${privateKey}\n-----END PRIVATE KEY-----` };
}

export function readKnowledgeTeamCertificates(chain: string, address: string) {
  const blocks = chain.match(/-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\s]+-----END CERTIFICATE-----/gu);
  if (blocks?.length !== 2) throw teamError('Astra 团队证书链无效。');
  const [leaf, authority] = blocks.map((pem) => new X509Certificate(pem));
  if (leaf.ca || !authority.ca || leaf.checkIP(address) !== address || !leaf.checkIssued(authority) || !leaf.verify(authority.publicKey)) throw teamError('Astra 团队证书链无效。');
  return { leaf, authority };
}

interface TeamInvite {
  address: string;
  port: number;
  certificate: string;
  token: string;
}

const invitePrefix = 'astra-team-v1.';

export function formatKnowledgeTeamInvite(invite: TeamInvite): string {
  return invitePrefix + Buffer.from(JSON.stringify(invite)).toString('base64url');
}

export function teamInvitePort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export function parseKnowledgeTeamInvite(code: unknown): TeamInvite {
  if (typeof code !== 'string' || code.length > 8000 || !code.trim().startsWith(invitePrefix)) throw teamError('请输入有效的 Astra 团队邀请。');
  try {
    const data = JSON.parse(Buffer.from(code.trim().slice(invitePrefix.length), 'base64url').toString('utf8')) as TeamInvite;
    if (!data || typeof data.address !== 'string' || !isPrivateTeamAddress(data.address) || !teamInvitePort(data.port) || typeof data.certificate !== 'string' || data.certificate.length > 4000 || !validTeamToken(data.token))
      throw new Error('invite');
    const { leaf, authority } = readKnowledgeTeamCertificates(data.certificate, data.address);
    return { address: data.address, port: data.port, certificate: `${leaf.toString()}\n${authority.toString()}`, token: data.token };
  } catch {
    throw teamError('Astra 团队邀请中的地址或证书无效。');
  }
}

export function teamConnectionId(invite: TeamInvite): string {
  return createHash('sha256').update(invite.certificate).update(invite.token).digest('hex').slice(0, 48);
}

export function requestKnowledgeTeam<T>(invite: TeamInvite, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: unknown): Promise<T> {
  const { leaf, authority } = readKnowledgeTeamCertificates(invite.certificate, invite.address);
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const signal = AbortSignal.timeout(20_000);
  return new Promise((resolve, reject) => {
    const failConnection = () => reject(teamError('无法连接 Astra 托管主机。请检查主机是否在线，以及团队邀请是否仍有效。', 502));
    const outgoing = request(
      {
        hostname: invite.address,
        port: invite.port,
        path: knowledgeTeamProtocol + path,
        method,
        agent: false,
        ca: authority.toString(),
        minVersion: 'TLSv1.2',
        signal,
        checkServerIdentity: (host, peer) => (peer.raw.equals(leaf.raw) ? checkServerIdentity(host, peer) : new Error('Astra 团队主机身份已变更。')),
        headers: {
          Authorization: `Bearer ${invite.token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
        },
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        let length = 0;
        incoming.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > 4 * 1024 * 1024) incoming.destroy(new Error('Response too large'));
          else chunks.push(chunk);
        });
        incoming.once('error', failConnection);
        incoming.once('end', () => {
          const code = incoming.statusCode ?? 502;
          if (code === 401 || code === 403) return reject(teamError('邀请已过期、成员已撤销，或当前角色没有此操作的权限。', code));
          try {
            const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
            if (code >= 200 && code < 300) resolve(value);
            else if (code === 409) reject(teamError('资料已变化或由目录文件管理，请重新打开资料。', 409));
            else reject(teamError(`Astra 团队主机操作失败（HTTP ${code}）。`, code >= 400 && code <= 599 ? code : 502));
          } catch {
            failConnection();
          }
        });
      },
    );
    outgoing.once('error', failConnection);
    outgoing.end(body);
  });
}
