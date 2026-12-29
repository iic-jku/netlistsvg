* Folded cascode OTA
.subckt folded vinp vinn vout vb1 vb2 vb3 vb4 vdd vss
M0 p vb4 vdd vdd pmos w=20u l=0.5u
M1 a vinp p vdd pmos w=20u l=0.2u
M2 b vinn p vdd pmos w=20u l=0.2u
M3 a vb1 vss vss nmos w=10u l=0.5u
M4 b vb1 vss vss nmos w=10u l=0.5u
M5 x vb2 a vss nmos w=10u l=0.2u
M6 vout vb2 b vss nmos w=10u l=0.2u
M7 x vb3 c vdd pmos w=20u l=0.2u
M8 vout vb3 d vdd pmos w=20u l=0.2u
M9 c x vdd vdd pmos w=20u l=0.5u
M10 d x vdd vdd pmos w=20u l=0.5u
.ends
