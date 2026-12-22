import * as THREE from 'three';
import * as xb from 'xrblocks';

/**
 * Preserved legacy XR Blocks starter scene (?mode=xr).
 * Kept intact so existing XR functionality is not removed.
 */
class MainScript extends xb.Script {
  player?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhongMaterial>;

  init() {
    this.add(new THREE.HemisphereLight(0xffffff, 0x666666, /*intensity=*/ 3));

    const geometry = new THREE.CylinderGeometry(
      0.2,
      0.2,
      0.4,
      /*segments=*/ 32,
    );
    const material = new THREE.MeshPhongMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.8,
    });
    this.player = new THREE.Mesh(geometry, material);
    this.player.position.set(0, xb.user.height - 0.5, -xb.user.objectDistance);
    this.add(this.player);
  }

  onSelectEnd(_event: xb.SelectEvent) {
    this.player?.material.color.set(Math.random() * 0xffffff);
  }

  onSelecting(_event: xb.SelectEvent) {
    this.player?.material.color.set(0x66ccff);
  }

  dispose() {
    this.player?.geometry.dispose();
    this.player?.material.dispose();
  }
}

export function startLegacyXrScene() {
  xb.add(new MainScript());
  xb.init(new xb.Options());
}
