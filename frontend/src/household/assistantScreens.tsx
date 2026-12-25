export const guides = {
  gemini: {
    setup: "https://gemini.google.com/apps",
    help: "https://support.google.com/gemini/answer/17209137",
    chat: "https://gemini.google.com/app",
    navigation: (
      <div className="relative max-w-2xl">
        <img
          loading="lazy"
          className="block h-auto w-full rounded-xl"
          src="/gemini-guide/navigation.png"
          width="1260"
          height="238"
          alt=""
        />
        <span className="absolute top-[76%] left-[0.6%] h-[19%] w-[13%] rounded-sm ring-2 ring-lime-300" />
        <span className="absolute top-[4%] left-[51%] h-[21%] w-[11%] rounded-sm ring-2 ring-lime-300" />
        <span className="absolute top-[50%] left-[90%] h-[20%] w-[9%] rounded-sm ring-2 ring-lime-300" />
      </div>
    ),
    form: (
      <img
        loading="lazy"
        className="h-auto w-full max-w-xs rounded-xl"
        src="/gemini-guide/empty.png"
        width="560"
        height="390"
        alt=""
      />
    ),
  },
  chatgpt: {
    setup: "https://chatgpt.com/plugins",
    help: "https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt",
    chat: "https://chatgpt.com/",
    navigation: (
      <div className="flex flex-wrap items-start gap-3">
        <div className="relative w-full max-w-[248px]">
          <img
            loading="lazy"
            className="block h-auto w-full rounded-xl"
            src="/chatgpt-guide/nav-plugins.png"
            width="248"
            height="208"
            alt=""
          />
          <span className="absolute top-[81%] left-[3%] h-[16%] w-[94%] rounded-sm ring-2 ring-lime-300" />
        </div>
        <div className="relative w-full max-w-[360px]">
          <img
            loading="lazy"
            className="block h-auto w-full rounded-xl"
            src="/chatgpt-guide/plugins-add.png"
            width="360"
            height="200"
            alt=""
          />
          <span className="absolute top-[8%] left-[73.5%] h-[18%] w-[22%] rounded-full ring-2 ring-lime-300" />
          <span className="absolute top-[69%] left-[37%] h-[18%] w-[56%] rounded-sm ring-2 ring-lime-300" />
        </div>
      </div>
    ),
    form: (
      <div className="relative max-w-md">
        <img
          loading="lazy"
          className="block h-auto w-full rounded-xl"
          src="/chatgpt-guide/custom-mcp-server.png"
          width="600"
          height="760"
          alt=""
        />
        <span className="absolute top-[18.4%] left-[3.3%] h-[4.7%] w-[91.7%] rounded-sm ring-2 ring-lime-300" />
        <span className="absolute top-[40.3%] left-[3.3%] h-[4.7%] w-[91.7%] rounded-sm ring-2 ring-lime-300" />
      </div>
    ),
  },
  claude: {
    setup: "https://claude.ai/plugins",
    help: "https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities",
    chat: "https://claude.ai/new",
    navigation: (
      <div className="flex flex-wrap items-start gap-3">
        <div className="relative w-full max-w-[206px]">
          <img
            loading="lazy"
            className="block h-auto w-full rounded-xl"
            src="/claude-guide/sidebar.png"
            width="255"
            height="255"
            alt=""
          />
          <span className="absolute top-[86%] left-[3%] h-[12%] w-[94%] rounded-sm ring-2 ring-lime-300" />
        </div>
        <div className="relative w-full max-w-[326px]">
          <img
            loading="lazy"
            className="block h-auto w-full rounded-xl"
            src="/claude-guide/add.png"
            width="326"
            height="128"
            alt=""
          />
          <span className="absolute top-[18%] left-[78%] h-[22%] w-[19%] rounded-sm ring-2 ring-lime-300" />
          <span className="absolute top-[71%] left-[35%] h-[22%] w-[60%] rounded-sm ring-2 ring-lime-300" />
        </div>
      </div>
    ),
    form: (
      <img
        loading="lazy"
        className="block h-auto w-full max-w-xl rounded-xl"
        src="/claude-guide/server.png"
        width="720"
        height="432"
        alt=""
      />
    ),
  },
};
