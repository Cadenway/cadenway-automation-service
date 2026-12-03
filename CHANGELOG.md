# Changelog

## [0.4.0](https://github.com/Cadenway/cadenway-automation-service/compare/v0.3.0...v0.4.0) (2026-12-03)


### Features

* **automation:** dispatch comment and notification rule actions ([#29](https://github.com/Cadenway/cadenway-automation-service/issues/29)) ([241d6ec](https://github.com/Cadenway/cadenway-automation-service/commit/241d6ec0d2fb08f9a9234093e78f71856663490c))
* **automation:** manage and execute task rules durably ([#27](https://github.com/Cadenway/cadenway-automation-service/issues/27)) ([85e11c4](https://github.com/Cadenway/cadenway-automation-service/commit/85e11c46f58c1bdfa583fa97baba729f33a9edb7))
* **automations:** claim each execution and skip runs over the monthly allowance ([#37](https://github.com/Cadenway/cadenway-automation-service/issues/37)) ([c0c8973](https://github.com/Cadenway/cadenway-automation-service/commit/c0c8973c54cb54e4b2c298249a8fe294315f10bc))
* **organization-deletion:** reconcile the stopped runs with organization-service ([#39](https://github.com/Cadenway/cadenway-automation-service/issues/39)) ([1d6b10c](https://github.com/Cadenway/cadenway-automation-service/commit/1d6b10c92ee2b1010771be510dbe4e74a9069a7d))
* **organization-deletion:** stop runs and erase the automations of deleted organizations ([#38](https://github.com/Cadenway/cadenway-automation-service/issues/38)) ([7475911](https://github.com/Cadenway/cadenway-automation-service/commit/7475911406196dd27f7dd0a561223a64c1367d15))


### Bug Fixes

* **automation:** activate the published service kit protections ([#31](https://github.com/Cadenway/cadenway-automation-service/issues/31)) ([70ec3b7](https://github.com/Cadenway/cadenway-automation-service/commit/70ec3b748686ac4ff3b3c2c463996ba450a5591d))
* **automation:** bound rule fan-out and expire receipts ([#30](https://github.com/Cadenway/cadenway-automation-service/issues/30)) ([bee3a77](https://github.com/Cadenway/cadenway-automation-service/commit/bee3a778811a61e3e22edfdb3e4c715c0b797cf2))
* **automation:** settle reserved actions while admission is paused ([#32](https://github.com/Cadenway/cadenway-automation-service/issues/32)) ([c5f5838](https://github.com/Cadenway/cadenway-automation-service/commit/c5f58384a9ec083fe2257ef5df996bcf70d45dce))

## [0.3.0](https://github.com/Cadenway/cadenway-automation-service/compare/v0.2.0...v0.3.0) (2026-11-16)


### Features

* wire messaging and the outbox onto nest-common 0.3.0 ([#19](https://github.com/Cadenway/cadenway-automation-service/issues/19)) ([149c588](https://github.com/Cadenway/cadenway-automation-service/commit/149c588790cdbf2dc8274f0b54d844dbd9e2fabd))


### Bug Fixes

* **deploy:** keep the migrator url out of the running service ([#21](https://github.com/Cadenway/cadenway-automation-service/issues/21)) ([ca32f0e](https://github.com/Cadenway/cadenway-automation-service/commit/ca32f0e0fda909a8e7123876978a4dd85899f9ed))

## [0.2.0](https://github.com/Cadenway/cadenway-automation-service/compare/v0.1.0...v0.2.0) (2026-11-15)


### Features

* wire the service onto the published service kit ([#16](https://github.com/Cadenway/cadenway-automation-service/issues/16)) ([009652a](https://github.com/Cadenway/cadenway-automation-service/commit/009652a40f9978ad8c6e76a5f0cf1affd5b5f39d))

## 0.1.0 (2026-11-12)


### Bug Fixes

* **deploy:** sign the deploy commits with the bot's noreply address ([#3](https://github.com/Cadenway/cadenway-automation-service/issues/3)) ([c68a934](https://github.com/Cadenway/cadenway-automation-service/commit/c68a934c076d8de461cee0d24ab5146f85502f75))
