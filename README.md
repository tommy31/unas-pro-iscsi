# unas-pro-iscsi

iSCSI sur un Ubiquiti UNAS Pro, piloté depuis les écrans iSCSI d'UniFi Drive.

Testé sur un seul appareil : UniFi OS 6.0.20, UniFi Drive 4.6.4, noyau `5.10.216-alpine-unas` (arm64), pool btrfs.

## Avertissement

Ce projet n'est pas supporté par Ubiquiti. Il charge des modules noyau compilés hors arbre sur un NAS qui porte des données, et il ajoute un service root. La bannière SSH d'Ubiquiti indique que ce type de modification annule la garantie. Sauvegardez vos données avant tout essai.

## Objet

UniFi Drive contient des écrans iSCSI, mais son serveur les refuse sur un pool btrfs et le noyau du UNAS Pro n'a pas de cible iSCSI. Ce dépôt apporte les trois pièces manquantes, sans modifier aucun fichier d'Ubiquiti :

1. les modules noyau LIO (`target_core_mod`, `target_core_file`, `iscsi_target_mod`), compilés pour le noyau exact du NAS ;
2. le chargement de ces modules et la restauration des cibles au démarrage, après le montage du volume de Drive ;
3. un service, `unas-iscsid`, qui répond aux appels iSCSI des écrans de Drive en pilotant LIO.

## Contenu

| Chemin | Rôle |
|---|---|
| `build.sh` | compile les modules LIO dans un conteneur Debian 13 arm64 |
| `nas/load-modules.sh` | charge les modules au démarrage du NAS |
| `nas/install.sh` | installe les unités systemd sur le NAS |
| `nas/nginx-apply.sh` | remet les règles nginx en place après chaque démarrage de nginx |
| `nas/test-nginx-apply.sh` | teste `nginx-apply.sh` contre un faux nginx |
| `nas/units/` | unités systemd |
| `nas/nginx/` | règles nginx : affichage des écrans iSCSI et routage vers `unas-iscsid` |
| `nas/ui/lio_apply.py` | applique une modification à LIO avec `rtslib-fb`, puis sauvegarde la configuration |
| `server/` | `unas-iscsid`, en Go |
| `k8s/test-iscsi.yaml` | test d'un volume iSCSI statique depuis Kubernetes |
| `tools/` | outils d'inspection de binaires Go |
| `docs/` | journal détaillé de l'installation |

Les fichiers copiés depuis le NAS (`from-unas/`) et les sorties de compilation (`out/`) ne sont pas versionnés.

## Utilisation

### Modules noyau

`build.sh` s'exécute dans un conteneur `debian:trixie` arm64. Il attend deux fichiers du NAS dans `/in` : `kheaders.tar.xz` (copie de `/sys/kernel/kheaders.tar.xz`) et `config.gz` (copie de `/proc/config.gz`). Il télécharge les sources `linux-5.10.216` et écrit les modules dans `/out`.

Les modules ne se chargent que sur le noyau pour lequel ils ont été compilés. Après une mise à jour du firmware qui change le noyau, il faut les recompiler.

### Sur le NAS

Les fichiers vivent dans `/persistent/unas-iscsi/` :

| Chemin sur le NAS | Source |
|---|---|
| `modules/<version du noyau>/` | modules allégés et leur `SHA256SUMS` |
| `load-modules.sh`, `install.sh`, `nginx-apply.sh`, `units/`, `nginx/` | `nas/` |
| `ui/unas-iscsid` | binaire compilé depuis `server/` |
| `ui/lio_apply.py` | `nas/ui/lio_apply.py` |

`install.sh` exige le paquet `targetcli-fb` et un volume de Drive monté. Il ne faut jamais monter le pool avant le démon de stockage d'Ubiquiti (`usd`) : celui-ci ne monte le volume de Drive que si le périphérique n'est monté nulle part.

`nginx.service` vide son dossier de règles (`/data/unifi-core/config/http/`) à chaque démarrage. `unas-iscsi-nginx.service` y remet les deux règles iSCSI une fois celles de Drive réécrites, et les retire si `nginx -t` les refuse.

Les LUN sont des fichiers image dans `/mnt/iscsi`, un sous-volume btrfs `@iscsi` sans copie sur écriture.

### Correspondance avec les écrans de Drive

| Écran Drive | LIO |
|---|---|
| Host Group | une cible iSCSI, portail `0.0.0.0:3260` |
| Host Initiator IQN | une ACL de la cible |
| LUN | un fichier image, exporté par les cibles choisies |
| Sync `standard` / `disabled` | cache d'écriture coupé / actif |
| Thin / Thick | fichier creux / fichier alloué |

Record Size et Compression sont des réglages ZFS : ils sont ignorés.

## Paramètres de `unas-iscsid`

| Option | Défaut | Rôle |
|---|---|---|
| `-listen` | `127.0.0.1:16090` | adresse d'écoute, boucle locale uniquement |
| `-record` | aucun | fichier où chaque appel de modification est inscrit |
| `-configfs` | `/sys/kernel/config/target` | racine LIO lue pour les listes |
| `-pool-id` | aucun | identifiant du pool de stockage affiché par Drive |
| `-write-roles` | aucun | rôles UniFi autorisés à modifier ; vide : lecture seule |
| `-lun-dir` | `/mnt/iscsi` | dossier des fichiers image |
| `-helper` | `/persistent/unas-iscsi/ui/lio_apply.py` | script qui applique les modifications |

Le service ne reçoit que les appels que nginx a authentifiés avec la session UniFi OS. Une modification exige en plus un rôle autorisé et le jeton CSRF de la session.

## Exemples

Tests du service :

```bash
docker run --rm -v "$PWD/server:/src:ro" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && go vet ./... && go test -cover ./...'
```

Tests du script LIO :

```bash
docker run --rm -v "$PWD/nas/ui:/ui:ro" debian:trixie bash -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 >/dev/null && cd /tmp && cp /ui/*.py . && python3 -m unittest -q test_lio_apply'
```

Tests de `nginx-apply.sh` :

```bash
docker run --rm -v "$PWD/nas:/nas:ro" debian:trixie bash /nas/test-nginx-apply.sh
```

Compilation du binaire arm64 :

```bash
mkdir -p out/ui && docker run --rm -v "$PWD/server:/src:ro" -v "$PWD/out/ui:/out" golang:1 sh -c 'cp -r /src /tmp/s && cd /tmp/s && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o /out/unas-iscsid .'
```

## Limites connues

- Pas de CHAP : les hôtes sont filtrés par leur IQN seulement.
- Le nom, la taille, le type et le Sync d'un LUN sont fixés à sa création.
- Supprimer un LUN efface son fichier image, sans corbeille.
- Un LUN thin peut remplir le volume partagé avec Drive.
- Le noyau du UNAS Pro n'a ni seccomp ni filtrage BPF par cgroup : le service a `CAP_SYS_ADMIN` et doit être considéré comme un service root.
- Une mise à jour du firmware remet `/etc` à zéro : il faut relancer `install.sh`, et recompiler les modules si le noyau a changé. Ce cas n'a pas été testé.

## Documentation

- [docs/plan-iscsi-targetcli.md](docs/plan-iscsi-targetcli.md) : plan et journal de l'installation, phase par phase.
