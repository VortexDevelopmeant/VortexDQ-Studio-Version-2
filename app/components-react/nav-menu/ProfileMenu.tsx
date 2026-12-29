import * as remote from '@electron/remote';
import { Button, Input, message, Popconfirm } from 'antd';
import { useRealmObject } from 'components-react/hooks/realm';
import { useVortexdqAccount } from 'components-react/shared/VortexdqSignIn';
import React, { useState } from 'react';
import { $t } from 'services/i18n';
import { Services } from '../service-provider';
import styles from './ProfileMenu.m.less';

/** What opens under the profile picture: the account, friends, and logging in or out. */
export default function ProfileMenu(p: { onClose: () => void; onLogOut: () => void }) {
  const { FriendsService } = Services;
  const { signedIn, signingIn, name, error, signIn } = useVortexdqAccount();
  const { code, reachable, friends, incoming, outgoing } = useRealmObject(FriendsService.state);
  const [newCode, setNewCode] = useState('');
  const [busy, setBusy] = useState(false);

  /** @param action returns what went wrong, or nothing */
  async function run(action: Promise<string>, done = '') {
    setBusy(true);
    const problem = await action.catch(() => $t('That did not work. Try again.'));
    setBusy(false);
    if (problem) message.error(problem);
    else if (done) message.success(done);
    return !problem;
  }

  async function add() {
    if (!newCode.trim()) return;
    const added = await run(FriendsService.actions.return.add(newCode), $t('Request sent'));
    if (added) setNewCode('');
  }

  async function copyCode() {
    await remote.clipboard.writeText(code);
    message.success($t('Code copied. Send it to a friend.'));
  }

  if (!signedIn) {
    return (
      <div className={styles.menu} data-name="profile-menu">
        <strong>{$t('VortexDQ account')}</strong>
        <p>{$t('Log in to add friends and bring guests into your show.')}</p>
        {error && <p className={styles.error}>{error}</p>}
        <Button type="primary" block loading={signingIn} onClick={signIn} data-name="log-in">
          {$t('Log In')}
        </Button>
      </div>
    );
  }

  const sorted = [...friends].sort((a, b) => Number(b.online) - Number(a.online));

  return (
    <div className={styles.menu} data-name="profile-menu">
      <strong className={styles.name}>{name}</strong>

      <h4>{$t('Friends')}</h4>
      {!reachable && <p className={styles.error}>{$t('Friends can not be reached right now.')}</p>}
      <div className={styles.list}>
        {incoming.map(person => (
          <div key={person.id} className={styles.row}>
            <span className={styles.grow}>
              {person.name}
              <small>{$t('Wants to be friends')}</small>
            </span>
            <Button
              size="small"
              type="primary"
              disabled={busy}
              onClick={() => run(FriendsService.actions.return.answer(person.id, true))}
            >
              {$t('Accept')}
            </Button>
            <Button
              size="small"
              disabled={busy}
              onClick={() => run(FriendsService.actions.return.answer(person.id, false))}
            >
              {$t('Decline')}
            </Button>
          </div>
        ))}

        {sorted.map(friend => (
          <div key={friend.id} className={styles.row}>
            <i className={friend.online ? styles.online : styles.offline} />
            <span className={styles.grow}>
              {friend.name}
              <small>
                {friend.note === 'invite' && $t('Invites you to their show')}
                {friend.note === 'ask' && $t('Wants to join your show')}
                {!friend.note && (friend.online ? $t('Online') : $t('Offline'))}
              </small>
            </span>
            {friend.note === 'invite' ? (
              <Button
                size="small"
                type="primary"
                disabled={busy}
                onClick={() => run(FriendsService.actions.return.join(friend.id))}
              >
                {$t('Join')}
              </Button>
            ) : (
              <>
                <Button
                  size="small"
                  type={friend.note === 'ask' ? 'primary' : 'default'}
                  disabled={busy || !friend.online}
                  onClick={() =>
                    run(FriendsService.actions.return.invite(friend.id), $t('Invite sent'))
                  }
                >
                  {friend.note === 'ask' ? $t('Let in') : $t('Invite')}
                </Button>
                {!friend.note && (
                  <Button
                    size="small"
                    disabled={busy || !friend.online}
                    onClick={() =>
                      run(FriendsService.actions.return.askToJoin(friend.id), $t('Request sent'))
                    }
                  >
                    {$t('Ask to join')}
                  </Button>
                )}
              </>
            )}
            <Popconfirm
              title={$t('Unfriend %{name}?', { name: friend.name })}
              okText={$t('Unfriend')}
              cancelText={$t('Cancel')}
              onConfirm={() => run(FriendsService.actions.return.remove(friend.id))}
            >
              <Button size="small" type="text" disabled={busy}>
                {$t('Unfriend')}
              </Button>
            </Popconfirm>
          </div>
        ))}

        {outgoing.map(person => (
          <div key={person.id} className={styles.row}>
            <span className={styles.grow}>
              {person.name}
              <small>{$t('Has not answered yet')}</small>
            </span>
          </div>
        ))}
        {!friends.length && !incoming.length && !outgoing.length && (
          <p>{$t('Nobody yet. Send your code to a friend, or type in theirs.')}</p>
        )}
      </div>

      <div className={styles.row}>
        <Input
          className={styles.grow}
          value={newCode}
          maxLength={20}
          placeholder={$t("Your friend's code")}
          onChange={e => setNewCode(e.target.value)}
          onPressEnter={add}
        />
        <Button type="primary" disabled={busy || !newCode.trim()} onClick={add}>
          {$t('Add')}
        </Button>
      </div>
      {code && (
        <div className={styles.row}>
          <span className={styles.grow}>
            {$t('Your code')}: <b>{code}</b>
          </span>
          <Button size="small" onClick={copyCode}>
            {$t('Copy')}
          </Button>
        </div>
      )}

      <hr />
      <Button
        block
        danger
        data-name="log-out"
        onClick={() => {
          p.onClose();
          p.onLogOut();
        }}
      >
        {$t('Log Out')}
      </Button>
    </div>
  );
}
