* StrongARM comparator
.subckt strongarm vinp vinn clk voutp voutn vdd vss
M1 a vinp p vss nmos w=4u l=0.13u
M2 b vinn p vss nmos w=4u l=0.13u
M3 voutn voutp a vss nmos w=2u l=0.13u
M4 voutp voutn b vss nmos w=2u l=0.13u
M5 voutn voutp vdd vdd pmos w=2u l=0.13u
M6 voutp voutn vdd vdd pmos w=2u l=0.13u
M7 p clk vss vss nmos w=4u l=0.13u
MS1 voutn clk vdd vdd pmos w=1u l=0.13u
MS2 voutp clk vdd vdd pmos w=1u l=0.13u
.ends
