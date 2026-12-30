// SPDX-License-Identifier: MPL-2.0
`timescale 1ps/1ps

module x_memory_image_tb;
  logic [31:0] mem[0:63];
  string image;
  logic clk = 0;
  logic [5:0] addr = 35;
  logic [31:0] idata = 0, data = 32'h0000a500;
  logic [5:0] next_addr = 2;
  logic [31:0] next_data = 0;
  logic [3:0] be = 0;

  always #1 clk = ~clk;
  always @(posedge clk) begin
    next_data <= mem[next_addr];
    next_addr <= next_addr + 1;
  end
  always @(posedge clk) begin
    idata <= mem[addr];
    for (int b = 0; b < 4; b++)
      if (be[b]) mem[addr][8*b+:8] <= data[8*b+:8];
  end

  initial begin
    for (int i = 0; i < 64; i++) mem[i] = 32'h00000013;
    if (!$value$plusargs("image=%s", image)) $fatal(1, "image missing");
    $readmemh(image, mem, 32);
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_memory_image_tb, "+all");
    #2 if (idata !== 32'h293) $fatal;
    addr = 36;
    #2 if (idata !== 32'h124) $fatal;
    addr = 35;
    be = 4'b0010;
    #2 if (idata !== 32'h293 || mem[35] !== 32'ha593) $fatal;
    be = 0;
    #2 if (idata !== 32'ha593) $fatal;
    $finish;
  end
endmodule
