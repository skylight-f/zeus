import type { KnowledgeShareRole, KnowledgeTeamConnection, KnowledgeTeamGrant, KnowledgeTeamHostSettings, KnowledgeTeamMember } from '@astra/shared';
import { randomUUID } from 'node:crypto';
import type { AstraDatabasePort } from './databasePort.js';

type StoredHost = KnowledgeTeamHostSettings & { certificate: string; keyRef: string };
const memberColumns = 'id, name, expires_at AS expiresAt, joined_at AS joinedAt';

export class KnowledgeTeamRepository {
  constructor(private readonly db: AstraDatabasePort) {}

  readHost(): StoredHost | undefined {
    return this.db.get<StoredHost>('SELECT name, address, port, certificate, key_ref AS keyRef FROM knowledge_team_host WHERE singleton = 1');
  }

  saveHost(host: StoredHost): void {
    this.db.durableTransactionSync(() =>
      this.db.execute(
        `INSERT INTO knowledge_team_host (singleton, name, address, port, certificate, key_ref) VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT (singleton) DO UPDATE SET name = excluded.name, address = excluded.address, port = excluded.port, certificate = excluded.certificate, key_ref = excluded.key_ref`,
        [host.name, host.address, host.port, host.certificate, host.keyRef],
      ),
    );
  }

  listMembers(): KnowledgeTeamMember[] {
    return this.db.select<KnowledgeTeamMember>(`SELECT ${memberColumns} FROM knowledge_team_members ORDER BY name COLLATE NOCASE, id`);
  }

  invite(name: string, tokenHash: string, expiresAt: string): KnowledgeTeamMember {
    const id = randomUUID();
    this.db.durableTransactionSync(() => this.db.execute('INSERT INTO knowledge_team_members (id, name, token_hash, expires_at) VALUES (?, ?, ?, ?)', [id, name, tokenHash, expiresAt]));
    return { id, name, expiresAt, joinedAt: null };
  }

  memberForToken(tokenHash: string): KnowledgeTeamMember | undefined {
    return this.db.get<KnowledgeTeamMember>(`SELECT ${memberColumns} FROM knowledge_team_members WHERE token_hash = ?`, [tokenHash]);
  }

  join(member: KnowledgeTeamMember, tokenHash: string, now: string): KnowledgeTeamMember | undefined {
    return this.db.durableTransactionSync(() => {
      this.db.execute('UPDATE knowledge_team_members SET joined_at = ? WHERE id = ? AND token_hash = ? AND joined_at IS NULL AND expires_at > ?', [now, member.id, tokenHash, now]);
      return this.memberForToken(tokenHash);
    });
  }

  revokeMember(id: string): void {
    this.db.durableTransactionSync(() => this.db.execute('DELETE FROM knowledge_team_members WHERE id = ?', [id]));
  }

  listGrants(memberId?: string): KnowledgeTeamGrant[] {
    return this.db.select<KnowledgeTeamGrant>(`SELECT member_id AS memberId, library_id AS libraryId, role FROM knowledge_team_grants${memberId ? ' WHERE member_id = ?' : ''} ORDER BY library_id, member_id`, memberId ? [memberId] : []);
  }

  role(memberId: string, libraryId: string): KnowledgeShareRole | undefined {
    return this.db.get<{ role: KnowledgeShareRole }>('SELECT role FROM knowledge_team_grants WHERE member_id = ? AND library_id = ?', [memberId, libraryId])?.role;
  }

  setGrant(memberId: string, libraryId: string, role: KnowledgeShareRole | null): boolean {
    return this.db.durableTransactionSync(() => {
      if (!this.db.get('SELECT 1 FROM knowledge_team_members WHERE id = ?', [memberId]) || !this.db.get('SELECT 1 FROM knowledge_libraries WHERE id = ?', [libraryId])) return false;
      if (!role) this.db.execute('DELETE FROM knowledge_team_grants WHERE member_id = ? AND library_id = ?', [memberId, libraryId]);
      else this.db.execute('INSERT INTO knowledge_team_grants (member_id, library_id, role) VALUES (?, ?, ?) ON CONFLICT (member_id, library_id) DO UPDATE SET role = excluded.role', [memberId, libraryId, role]);
      return true;
    });
  }

  listConnections(): KnowledgeTeamConnection[] {
    return this.db.select<KnowledgeTeamConnection>('SELECT id, name, address, member_name AS memberName FROM knowledge_team_connections ORDER BY name COLLATE NOCASE, id');
  }

  saveConnection(connection: KnowledgeTeamConnection): void {
    this.db.durableTransactionSync(() =>
      this.db.execute(
        `INSERT INTO knowledge_team_connections (id, name, address, member_name) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, address = excluded.address, member_name = excluded.member_name`,
        [connection.id, connection.name, connection.address, connection.memberName],
      ),
    );
  }

  removeConnection(id: string): void {
    this.db.durableTransactionSync(() => this.db.execute('DELETE FROM knowledge_team_connections WHERE id = ?', [id]));
  }
}
