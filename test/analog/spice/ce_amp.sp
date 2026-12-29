Common emitter amplifier
VCC vcc 0 12
Vin in 0 ac 1
C1 in b 10u
R1 vcc b 47k
R2 b 0 10k
RC vcc out 3.3k
RE e 0 1k
CE e 0 100u
Q1 out b e 2N3904
C2 out load 10u
RL load 0 10k
.model 2N3904 npn
.end
