# Plan : iSCSI sur UNAS Pro avec LIO et targetcli-fb (btrfs)

Statut au 2026-12-24 : phases 1 et 2 exécutées sur le UNAS, phases 3 à 7 non exécutées et non testées. Chaque phase qui modifie le NAS demande un accord explicite avant exécution.

Journal d'exécution :
- Phase 1 : premier essai en échec partiel. Le noyau Ubiquiti utilise ftrace CALL_OPS (`CONFIG_DYNAMIC_FTRACE_WITH_CALL_OPS=y`, `CONFIG_FUNCTION_ALIGNMENT=8`) ; les modules compilés avec les options standard ont provoqué `Misaligned patch-site` et la désactivation de ftrace jusqu'au redémarrage. Corrigé dans `build.sh` (`-fpatchable-function-entry=4,2`, `-fmin-function-alignment=8`). Second essai après redémarrage : 3 modules chargés sans alerte.
- Phase 2 : `targetcli-fb 1:2.1.53-1.3` et 5 dépendances installés, `targetcli ls` fonctionne. Le dossier `iscsi` de configfs n'apparaît qu'au premier appel de targetcli, pas au chargement des modules.
- Phase 3 : `dbroot` fixé à `/etc/rtslib-fb-target` après rechargement de `iscsi_target_mod`. Sous-volume `@iscsi` créé (ID 758), monté sur `/mnt/iscsi` en `0700` avec l'attribut `C`, hérité par les nouveaux fichiers. Montage non persistant : il disparaît au redémarrage, le sous-volume reste.
- Phase 4 : LUN de test `k8s-test` (10 Go, `/mnt/iscsi/k8s-test.img`), cible `iqn.2026-12.lan.unas:k8s-test`, portail `192.168.1.106:3260`, ACL `iqn.2026-12.lan.cluster-1:unas-test`, sans CHAP. Config enregistrée dans `/etc/rtslib-fb-target/saveconfig.json`. Constat : avec `sparse=true`, targetcli a tout de même alloué les 10 Go (2 extents) ; le LUN est donc thick.
- Phase 6 : fichiers de `nas/` installés sur le UNAS (`/persistent/unas-iscsi/`, 4 unités et 1 complément dans `/etc/systemd/system/`), unités activées, `saveconfig.json` recopié dans `/persistent`. Non validé par un redémarrage. Défaut connu avant redémarrage : l'adresse 192.168.1.106 vient de DHCP et n'arrive qu'à 75,8 s, après `multi-user.target` (73,8 s) ; la restauration de la cible tournerait avant, et le portail lié à cette IP ne pourrait pas s'ouvrir. `network-online.target` n'aide pas (atteint à 54 s, `systemd-networkd-wait-online` désactivé). Correction choisie : portail passé de `192.168.1.106:3260` à `0.0.0.0:3260`, qui s'ouvre sans attendre l'adresse. Le choix « portail limité à 192.168.1.106 » de la section 3 et de la phase 4 est donc abandonné ; l'ACL par IQN reste le seul filtre. Si le second port réseau est branché sur un autre réseau, l'iSCSI y sera exposé aussi.
- Phase 6, test par redémarrage : **régression**. `mnt-iscsi.mount` a monté le périphérique du pool à 41,9 s, avant le démon de stockage d'Ubiquiti. `usd` a alors journalisé `Device [vg940e40de-lv5d30813a] mounted, skip mount` et n'a pas monté le volume de Drive (`/volume/bb5f4058-...`) : Drive sans stockage, `smbd` inactif. L'iSCSI, lui, était reparti seul et un test d'écriture de 100 Mio a réussi. Correction immédiate : `rtslib-fb-targetctl.service` arrêté, `/mnt/iscsi` démonté, ces deux unités désactivées au démarrage. `usd` n'a pas remonté le volume de lui-même : un redémarrage est nécessaire. Leçon : ne jamais monter le périphérique du pool avant `usd` ; le hors-`local-fs.target` ne suffit pas, il faut déclencher le montage après l'apparition du volume de Drive.
- Phase 6, correction écrite sur le Mac (`nas/units/mnt-iscsi.mount`, `nas/install.sh`), installée sur le UNAS à chaud : volume de Drive toujours monté, iSCSI redémarré. Validée par un redémarrage à 12h01 : `usd` monte le volume de Drive à 48,4 s, `mnt-iscsi.mount` suit à 48,8 s, modules chargés à 54,6 s, cible restaurée à 56,1 s, adresse DHCP à 76,7 s. Drive, SMB, NFS actifs, 0 unité en échec ; 100 Mio écrits puis relus depuis le Mac avec SHA-256 identiques ; IQN inconnu refusé. Constat sur 3 démarrages : `usd` ne se déclare prêt (`Started usd.service`) qu'environ 0,3 s après avoir monté le volume de Drive, et `local-fs.target` suit. Le montage `@iscsi` est donc ordonné `After=usd.service local-fs.target`, refuse de démarrer si le volume de Drive n'est pas monté (`AssertPathIsMountPoint`), et n'est plus lancé par le démarrage lui-même : seul `rtslib-fb-targetctl.service` le tire. À l'arrêt, l'ordre observé est correct : cible arrêtée, `/mnt/iscsi` démonté, puis `usd` démonte son volume.
- Phase 5, Kubernetes : `k8s/test-iscsi.yaml` appliqué sur `cluster-1` (Talos v1.14.8). Échec : `MountVolume.WaitForAttach failed ... executable file not found in $PATH`. Le kubelet Talos n'a pas `iscsiadm`, le volume iSCSI natif n'y fonctionne pas ; il faut un pilote CSI avec son propre plugin de nœud.
- Phase 5, initiateur en espace utilisateur (`libiscsi`, `qemu-img`, conteneur sur le Mac en Wi-Fi) : découverte, connexion, INQUIRY et capacité corrects ; IQN non autorisé refusé (`Authorization failure(514)`) ; 200 Mio écrits puis relus, SHA-256 identiques. Débits indicatifs seulement : écriture 7,6 Mio/s, lecture 26,6 Mio/s, 2000 écritures synchrones de 4 Kio en 130 s (environ 15 par seconde). Non testés : redémarrage du NAS avec initiateur connecté, coupure réseau, charge prolongée, initiateur noyau filaire.

## 1. Objectif

Exposer des LUN iSCSI depuis le UNAS Pro, en dehors de UniFi Drive, tout en gardant SMB et NFS gérés par Drive.

Hors périmètre : faire apparaître l'iSCSI dans l'interface Drive. Drive 4.6.4 exige ZFS (`checkSupport`) et ne sait créer des LUN que par `zfsDriveManager`.

## 2. État constaté (lecture seule)

| Élément | Valeur |
|---|---|
| Modèle | UNAS Pro (`UNASPRO`, sysid `ea51`), Cortex-A57 x4, 8 Go |
| Firmware / Drive | UniFi OS `6.0.20`, `unifi-drive 4.6.4` |
| Système | Debian 13 (trixie), Python 3.13.5, systemd 257 |
| Noyau | `5.10.216-alpine-unas`, `CONFIG_TARGET_CORE` absent, modules non signés |
| Stockage | RAID1 `md3` > LVM (VG plein) > btrfs, sous-volume `@unifi` monté sur `/volume/bb5f4058-...`, 445 Go libres |
| Réseau | `enp0s2` 192.168.1.106/24, aucun pare-feu local (`iptables` vide) |
| NFS | servi par le noyau, exports générés par Drive dans `/etc/exports.d/` |
| apt | dépôts Debian déclarés, index non téléchargés (`targetcli-fb` introuvable sans `apt-get update`) |
| Port 3260 | libre |

Modules compilés sur le Mac, contrôles statiques passés (`vermagic`, 280 symboles résolus, taille de `struct module`) : `target_core_mod.ko`, `target_core_file.ko`, `target_core_iblock.ko`, `iscsi_target_mod.ko` dans `unas-iscsi/out/`.

## 3. Choix de conception

| Sujet | Choix | Raison |
|---|---|---|
| Emplacement des modules | `/persistent/unas-iscsi/modules/5.10.216-alpine-unas/`, chargés par `insmod` | Hors de `/lib/modules` : `modinfo target_core_mod` continue d'échouer, donc `init.sh` de Drive ne lance pas `setup_iscsi` et ne touche pas à targetcli |
| Stockage des LUN | sous-volume btrfs `@iscsi`, frère de `@unifi`, monté sur `/mnt/iscsi` | Invisible dans l'arborescence de Drive, pas pris dans ses snapshots |
| Type de backstore | `fileio` sur fichier, répertoire en `chattr +C` (pas de copie sur écriture) | Le VG n'a plus d'espace pour un LV dédié ; sans `+C`, un fichier image se fragmente sur btrfs |
| Cache d'écriture | `write_back=false` | Écritures synchrones : plus lent, mais pas de perte en cas de coupure |
| Accès | portail limité à 192.168.1.106:3260, ACL par IQN d'initiateur, CHAP | Pas de pare-feu sur le NAS |
| Persistance | tout l'état dans `/persistent/unas-iscsi/`, unités systemd réinstallables par script | La racine est un overlay, à considérer comme effacé à chaque mise à jour firmware |

Points à vérifier pendant l'exécution :
- `/persistent` survit bien à une mise à jour firmware (probable, non prouvé). Le dossier `/persistent/dpkg` laisse penser qu'UniFi OS y garde des paquets à réinstaller.
- Drive tolère un sous-volume frère de `@unifi` et un `/mnt/iscsi` monté. Risque : une opération de pool dans Drive (formatage, changement de RAID) détruit `@iscsi` sans avertir.

## 4. Prérequis

1. Sauvegarde vérifiée des données importantes du NAS (477 Go utilisés).
2. Accès SSH par clé fonctionnel (`~/.ssh/unas`).
3. Créneau où un redémarrage du NAS est acceptable.
4. IQN de l'initiateur connu (sur Proxmox : `cat /etc/iscsi/initiatorname.iscsi`).

## 5. Phases

Chaque phase a un critère de réussite et un retour arrière. Ne pas passer à la suivante si le critère échoue.

### Phase 1 : test de chargement des modules (non persistant)

But : prouver que les modules se chargent sur le vrai noyau. C'est la phase la plus risquée.

```bash
# Sur le Mac : alléger les modules (dans le conteneur de build)
strip --strip-debug out/*.ko

# Copier vers un dossier temporaire du NAS
scp -i ~/.ssh/unas out/*.ko root@192.168.1.106:/root/iscsi-test/

# Sur le NAS, dans cet ordre
insmod /root/iscsi-test/target_core_mod.ko
insmod /root/iscsi-test/target_core_file.ko
insmod /root/iscsi-test/iscsi_target_mod.ko
dmesg | tail -30
ls /sys/kernel/config/target
```

- Réussite : pas d'erreur ni de trace noyau dans `dmesg`, `/sys/kernel/config/target/` contient `core` et `iscsi`.
- Retour arrière : `rmmod iscsi_target_mod target_core_file target_core_mod`, ou redémarrage. Rien n'est persistant à ce stade.
- En cas de plantage noyau : redémarrage physique, le NAS revient à l'état d'origine.

`target_core_iblock.ko` n'est pas chargé : inutile pour des LUN en fichier.

### Phase 2 : installation de targetcli-fb

```bash
apt-get update
apt-get install -s --no-install-recommends targetcli-fb   # simulation, à relire avant
apt-get install --no-install-recommends targetcli-fb
targetcli ls
```

- Avant d'installer : relire la simulation. Arrêter si apt veut supprimer ou mettre à jour un paquet Ubiquiti (`unifi-*`, `ustd`, `ubnt-*`).
- Réussite : `targetcli ls` affiche l'arbre `backstores` / `iscsi`.
- Retour arrière : `apt-get purge targetcli-fb python3-rtslib-fb python3-configshell-fb`.
- Garder les `.deb` téléchargés dans `/persistent/unas-iscsi/debs/` pour une réinstallation hors ligne.

### Phase 3 : stockage des LUN

```bash
mkdir -p /mnt/btrfs-top /mnt/iscsi
mount -o subvolid=5 /dev/mapper/vg940e40de-lv5d30813a /mnt/btrfs-top
btrfs subvolume create /mnt/btrfs-top/@iscsi
umount /mnt/btrfs-top
mount -o subvol=/@iscsi,noatime /dev/mapper/vg940e40de-lv5d30813a /mnt/iscsi
chattr +C /mnt/iscsi
lsattr -d /mnt/iscsi
```

- Réussite : `lsattr` montre l'attribut `C`, `btrfs subvolume list` montre `@iscsi`.
- Retour arrière : `umount /mnt/iscsi`, puis `btrfs subvolume delete` du sous-volume (suppression de données : accord explicite requis).

### Phase 4 : cible, LUN et accès

Exemple pour un LUN de 100 Go destiné à Proxmox. Remplacer `<IQN_INITIATEUR>`.

```bash
T=iqn.2026-12.lan.unas:pve
targetcli /backstores/fileio create name=pve-lun0 file_or_dev=/mnt/iscsi/pve-lun0.img size=100G sparse=true write_back=false
targetcli /iscsi create $T
targetcli /iscsi/$T/tpg1/luns create /backstores/fileio/pve-lun0
targetcli /iscsi/$T/tpg1/portals delete 0.0.0.0 3260
targetcli /iscsi/$T/tpg1/portals create 192.168.1.106 3260
targetcli /iscsi/$T/tpg1/acls create <IQN_INITIATEUR>
targetcli saveconfig
```

- `sparse=true` : allocation à la demande (thin). Pour réserver l'espace : `sparse=false`.
- CHAP : à définir par toi sur l'ACL (`set auth userid=... password=...`), le secret ne doit pas passer par la conversation.
- Si la suppression du portail `0.0.0.0` échoue, c'est qu'il n'a pas été créé par défaut : passer à la ligne suivante.
- Réussite : `ss -ltn | grep 3260` montre l'écoute sur 192.168.1.106 uniquement.
- Retour arrière : `targetcli clearconfig confirm=True`, puis supprimer le fichier image.

### Phase 5 : test depuis un initiateur

Sur Proxmox ou une machine Linux :

```bash
iscsiadm -m discovery -t sendtargets -p 192.168.1.106
iscsiadm -m node -T iqn.2026-12.lan.unas:pve -p 192.168.1.106 --login
lsblk
```

Tests à passer : écriture puis relecture avec somme de contrôle, débit (`fio`), redémarrage du NAS avec initiateur connecté, coupure réseau de 30 secondes.

### Phase 6 : persistance au redémarrage

Trois unités systemd, ordonnées :

1. `unas-iscsi-modules.service` : lance `/persistent/unas-iscsi/load-modules.sh`. Le script refuse de charger si `uname -r` diffère de `5.10.216-alpine-unas` ou si un fichier `.ko` manque.
   Ordre imposé, constaté le 2026-12-24 : `target_core_mod`, `target_core_file`, puis `echo /etc/rtslib-fb-target > /sys/kernel/config/target/dbroot`, et seulement ensuite `iscsi_target_mod`. Si `iscsi_target_mod` est chargé avant, le noyau refuse de changer `dbroot` (`db_root: cannot be changed: target drivers registered`) et les réservations persistantes (APTPL) ne sont pas enregistrées.
2. `mnt-iscsi.mount` : monte `@iscsi` sur `/mnt/iscsi`.
3. `rtslib-fb-targetctl.service` (fournie par le paquet) avec un drop-in `Requires=` et `After=` sur les deux premières : restaure `/etc/rtslib-fb-target/saveconfig.json`.

Copie de `saveconfig.json` dans `/persistent/unas-iscsi/` à chaque `saveconfig`.

- Réussite : après redémarrage, la cible répond sans intervention et Drive, SMB et NFS fonctionnent comme avant.
- Retour arrière : `systemctl disable` des unités, suppression des fichiers d'unité.

### Phase 7 : procédure après mise à jour firmware

1. `uname -r` sur le NAS.
2. Noyau inchangé : lancer `/persistent/unas-iscsi/reinstall.sh` (réinstalle les `.deb`, les unités, restaure la config).
3. Noyau changé : les modules refusent de se charger (voulu). Recopier `kheaders.tar.xz` et `config.gz`, adapter `KVER` dans `build.sh`, recompiler, refaire la phase 1.
4. Si Ubiquiti active un jour `CONFIG_TARGET_CORE` dans son noyau : abandonner nos modules.

Désactiver les mises à jour automatiques du firmware tant que l'iSCSI est en service.

## 6. Retour arrière complet

```bash
systemctl disable --now rtslib-fb-targetctl.service unas-iscsi-modules.service mnt-iscsi.mount
targetcli clearconfig confirm=True
apt-get purge targetcli-fb python3-rtslib-fb python3-configshell-fb
```

Puis suppression des unités, de `/persistent/unas-iscsi/` et du sous-volume `@iscsi` (accord explicite requis pour ces suppressions), et redémarrage.

## 7. Risques

| Risque | Gravité | Parade |
|---|---|---|
| Plantage noyau au chargement ou sous charge (écart de structures internes) | Haute | Phase 1 non persistante, sauvegarde préalable, tests de charge en phase 5 |
| Mise à jour firmware qui change le noyau | Moyenne | Garde `uname -r` dans le script de chargement, procédure de la phase 7 |
| Opération de pool dans Drive qui détruit `@iscsi` | Haute | Ne pas modifier le pool depuis Drive sans avoir sauvegardé les LUN |
| Espace : un LUN thin peut remplir le btrfs et bloquer Drive | Moyenne | Somme des LUN inférieure à l'espace libre, ou LUN thick |
| Garantie Ubiquiti annulée (bannière SSH) | Acceptée | Aucune |
| Débit limité par le CPU et `write_back=false` | Basse | Mesurer en phase 5 |

## 8. Coexistence avec NFS

- NFS reste entièrement géré par Drive (`/etc/exports.d/shared-*.exports`). Ce plan n'y touche pas.
- iSCSI et NFS partagent le même btrfs et le même lien réseau, pas les mêmes fichiers.
- Usage type avec Proxmox : LUN iSCSI pour les disques de VM (LVM sur iSCSI), partage NFS de Drive pour les sauvegardes `vzdump`.
- Limite : les sauvegardes NFS et les LUN sont sur la même paire de disques RAID1. Une sauvegarde d'une VM dont le disque est sur un LUN du même NAS ne protège pas contre la perte du NAS.

## 9. Mini interface de pilotage (option)

Faisable, à côté de Drive.

| Sujet | Proposition |
|---|---|
| Technologie | Python 3.13 (déjà présent) avec la bibliothèque `rtslib-fb` installée par `targetcli-fb` : API native, pas d'appel shell |
| Forme | un service systemd, une page web unique, port dédié (par exemple 8445) |
| Fonctions | lister, créer, agrandir, supprimer un LUN ; créer une cible ; gérer les ACL d'initiateurs ; voir les sessions actives ; voir l'espace libre du btrfs |
| NFS | affichage en lecture seule des exports de Drive ; la création de partages reste dans Drive, qui régénère ses fichiers |
| Garde-fous | refus de créer un LUN au-delà de l'espace libre ; confirmation nommée avant suppression ; `saveconfig` et copie vers `/persistent` après chaque changement |
| Sécurité | le service tourne en root (configfs l'impose) : écoute sur une seule IP, TLS, authentification par jeton, validation stricte des noms et tailles, journal des opérations sans secrets |
| Emplacement | `/persistent/unas-iscsi/ui/`, réinstallé par `reinstall.sh` |

Limite : cette interface est indépendante de Drive. Elle ne s'intègre ni à son menu ni à ses comptes.

Ordre conseillé : valider les phases 1 à 5 en ligne de commande avant d'écrire l'interface, car elle dépend du chargement réussi des modules.
